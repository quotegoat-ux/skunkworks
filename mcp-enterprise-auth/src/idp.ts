// Enterprise IdP (think Okta / Entra / Ping). Two jobs in this flow:
//   1. OIDC single sign-on into the MCP client (authorization code + PKCE -> ID Token)
//   2. RFC 8693 Token Exchange: ID Token -> ID-JAG, after evaluating admin policy
//
// Everything is in memory. Login is simulated with `login_hint` so the demo can run headless.

import { createHash, randomUUID } from "node:crypto";
import { SignJWT, exportJWK, generateKeyPair, jwtVerify, createLocalJWKSet, type JWK } from "jose";
import {
  GRANT_TOKEN_EXCHANGE,
  JWT_TYP_ID_JAG,
  SCOPE_READ,
  SCOPE_WRITE,
  TOKEN_TYPE_ID_JAG,
  TOKEN_TYPE_ID_TOKEN,
  portOf,
  type StackUrls,
} from "./constants.ts";
import { authenticateClient, intersect, json, listen, oauthError, readForm, scopeSet, scopeString, type Running } from "./http.ts";

export interface User {
  sub: string;
  email: string;
  name: string;
  groups: string[];
  disabled?: boolean;
}

/** Admin-defined rule: which groups may use which client against which MCP server, with which scopes. */
export interface PolicyRule {
  description: string;
  clientId: string;
  /** Issuer of the MCP server's authorization server (Token Exchange `audience`). */
  audience: string;
  /** RFC 9728 resource identifier of the MCP server. */
  resource: string;
  groups: string[];
  scopes: string[];
}

export interface PolicyRequest {
  user: User;
  clientId: string;
  audience: string;
  resource: string;
  requested: Set<string> | null;
}

export type PolicyDecision =
  | { allowed: true; scopes: Set<string>; why: string[] }
  | { allowed: false; reason: string; why?: string[] };

/** Anything that can answer "may this user, via this client, get these scopes at this MCP server?" */
export type Policy = (req: PolicyRequest) => PolicyDecision;

export interface AuditEntry {
  at: number;
  sub: string;
  clientId: string;
  resource: string;
  requested: string;
  decision: PolicyDecision;
}

export interface IdpDirectory {
  users: { get(sub: string): User | undefined };
  policy: Policy;
  audit: AuditEntry[];
}

export const IDP_CLIENT_ID = "quotegoat-agent";
export const IDP_CLIENT_SECRET = "idp-secret-for-quotegoat-agent";
export const CLIENT_REDIRECT_URI = "http://localhost:9999/callback";

export function seedDirectory(urls: StackUrls): IdpDirectory {
  const users = new Map<string, User>(
    [
      { sub: "00u_alice", email: "alice@acme.example", name: "Alice (Sales)", groups: ["sales"] },
      { sub: "00u_bob", email: "bob@acme.example", name: "Bob (Engineering)", groups: ["engineering"] },
      { sub: "00u_carol", email: "carol@acme.example", name: "Carol (Contractor)", groups: ["contractors"] },
    ].map((u) => [u.sub, u]),
  );
  const target = { clientId: IDP_CLIENT_ID, audience: urls.asIssuer, resource: urls.mcpResource };
  const rules: PolicyRule[] = [
    { description: "Sales can read and write quotes", ...target, groups: ["sales"], scopes: [SCOPE_READ, SCOPE_WRITE] },
    { description: "Engineering can read quotes", ...target, groups: ["engineering"], scopes: [SCOPE_READ] },
  ];
  return { users, policy: rulePolicy(rules), audit: [] };
}

/** Flat admin rules: group -> (client, server) -> scopes. Pure, so it is easy to read and test. */
export const rulePolicy = (allRules: PolicyRule[]): Policy => (req) => {
  if (req.user.disabled) return { allowed: false, reason: "user is disabled" };
  const rules = allRules.filter(
    (r) =>
      r.clientId === req.clientId &&
      r.audience === req.audience &&
      r.resource === req.resource &&
      r.groups.some((g) => req.user.groups.includes(g)),
  );
  if (rules.length === 0) return { allowed: false, reason: "no policy grants this user + client access to this MCP server" };
  const permitted = new Set(rules.flatMap((r) => r.scopes));
  // Down-scope: grant what was asked for that policy allows. No `scope` means "everything policy allows".
  const scopes = req.requested ? intersect(req.requested, permitted) : permitted;
  if (scopes.size === 0) return { allowed: false, reason: "none of the requested scopes are permitted" };
  return { allowed: true, scopes, why: rules.map((r) => r.description) };
};

export interface Idp extends Running {
  directory: IdpDirectory;
}

export interface IdpOptions {
  /**
   * The client's identifier at each resource authorization server, keyed by that AS's issuer.
   * The ID-JAG's client_id must name the client as the *resource* AS knows it
   * (draft-ietf-oauth-identity-assertion-authz-grant §5), e.g. its CIMD URL.
   */
  clientIdAtAudience?: Record<string, string>;
}

export async function startIdp(urls: StackUrls, directory = seedDirectory(urls), opts: IdpOptions = {}): Promise<Idp> {
  const issuer = urls.idpIssuer;
  const { privateKey, publicKey } = await generateKeyPair("ES256");
  const kid = `idp-${randomUUID().slice(0, 8)}`;
  const publicJwk: JWK = { ...(await exportJWK(publicKey)), kid, alg: "ES256", use: "sig" };
  const ownJwks = createLocalJWKSet({ keys: [publicJwk] });
  const clientSecrets = { [IDP_CLIENT_ID]: IDP_CLIENT_SECRET };
  const codes = new Map<string, { sub: string; clientId: string; redirectUri: string; challenge: string; nonce?: string }>();

  const running = await listen(portOf(issuer), async (req, res, url) => {
    if (req.method === "GET" && url.pathname === "/.well-known/openid-configuration") {
      return json(res, 200, {
        issuer,
        authorization_endpoint: `${issuer}/authorize`,
        token_endpoint: `${issuer}/token`,
        jwks_uri: `${issuer}/jwks`,
        response_types_supported: ["code"],
        grant_types_supported: ["authorization_code", GRANT_TOKEN_EXCHANGE],
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: ["client_secret_basic", "client_secret_post"],
        subject_types_supported: ["public"],
        id_token_signing_alg_values_supported: ["ES256"],
        authorization_response_iss_parameter_supported: true,
        identity_chaining_requested_token_types_supported: [TOKEN_TYPE_ID_JAG],
      });
    }

    if (req.method === "GET" && url.pathname === "/jwks") {
      return json(res, 200, { keys: [publicJwk] });
    }

    if (req.method === "GET" && url.pathname === "/authorize") {
      const q = url.searchParams;
      const redirectUri = q.get("redirect_uri") ?? "";
      if (q.get("client_id") !== IDP_CLIENT_ID || redirectUri !== CLIENT_REDIRECT_URI) {
        return oauthError(res, 400, "invalid_request", "unknown client or redirect_uri");
      }
      if (q.get("code_challenge_method") !== "S256" || !q.get("code_challenge")) {
        return oauthError(res, 400, "invalid_request", "PKCE S256 required");
      }
      // Stand-in for the real login page + MFA: the demo passes login_hint=<sub>.
      const user = directory.users.get(q.get("login_hint") ?? "");
      if (!user || user.disabled) return oauthError(res, 400, "access_denied", "login failed");
      const code = randomUUID();
      codes.set(code, {
        sub: user.sub,
        clientId: IDP_CLIENT_ID,
        redirectUri,
        challenge: q.get("code_challenge")!,
        nonce: q.get("nonce") ?? undefined,
      });
      const back = new URL(redirectUri);
      back.searchParams.set("code", code);
      back.searchParams.set("state", q.get("state") ?? "");
      back.searchParams.set("iss", issuer); // RFC 9207
      res.writeHead(302, { location: back.toString() });
      return void res.end();
    }

    if (req.method === "POST" && url.pathname === "/token") {
      const form = await readForm(req);
      const clientId = authenticateClient(req, form, clientSecrets);
      if (!clientId) return oauthError(res, 401, "invalid_client", "client authentication failed");

      const grantType = form.get("grant_type");

      if (grantType === "authorization_code") {
        const entry = codes.get(form.get("code") ?? "");
        codes.delete(form.get("code") ?? "");
        const verifier = form.get("code_verifier") ?? "";
        const challenge = createHash("sha256").update(verifier).digest("base64url");
        if (!entry || entry.clientId !== clientId || entry.redirectUri !== form.get("redirect_uri") || entry.challenge !== challenge) {
          return oauthError(res, 400, "invalid_grant", "bad authorization code");
        }
        const user = directory.users.get(entry.sub)!;
        const idToken = await new SignJWT({ email: user.email, name: user.name, nonce: entry.nonce })
          .setProtectedHeader({ alg: "ES256", kid, typ: "JWT" })
          .setIssuer(issuer)
          .setSubject(user.sub)
          .setAudience(clientId)
          .setIssuedAt()
          .setExpirationTime("1h")
          .sign(privateKey);
        return json(res, 200, { id_token: idToken, access_token: randomUUID(), token_type: "Bearer", expires_in: 3600, scope: "openid email profile" });
      }

      if (grantType === GRANT_TOKEN_EXCHANGE) {
        // draft-ietf-oauth-identity-assertion-authz-grant §4.3
        if (form.get("requested_token_type") !== TOKEN_TYPE_ID_JAG) {
          return oauthError(res, 400, "invalid_request", "requested_token_type must be id-jag");
        }
        if (form.get("subject_token_type") !== TOKEN_TYPE_ID_TOKEN) {
          return oauthError(res, 400, "invalid_request", "this IdP only accepts ID Tokens as subject_token");
        }
        const audience = form.get("audience");
        if (!audience) return oauthError(res, 400, "invalid_request", "audience is required");

        let sub: string;
        try {
          // The ID Token must be ours, unexpired, and issued to the client that is now asking.
          const { payload } = await jwtVerify(form.get("subject_token") ?? "", ownJwks, { issuer, audience: clientId });
          sub = payload.sub!;
        } catch (e) {
          return oauthError(res, 400, "invalid_grant", `subject_token rejected: ${(e as Error).message}`);
        }
        const user = directory.users.get(sub);
        if (!user) return oauthError(res, 400, "invalid_grant", "unknown subject");

        // The extension makes `resource` optional; this sketch's IdP needs it to pick a policy.
        const resource = form.get("resource");
        if (!resource) return oauthError(res, 400, "invalid_target", "resource is required by this IdP");

        const requested = form.has("scope") ? scopeSet(form.get("scope")) : null;
        const decision = directory.policy({
          user,
          clientId,
          audience,
          resource,
          requested,
        });
        directory.audit.push({ at: Date.now(), sub: user.sub, clientId, resource, requested: scopeString(requested ?? []), decision });
        if (!decision.allowed) return oauthError(res, 400, "invalid_grant", `denied by enterprise policy: ${decision.reason}`);

        const scope = scopeString(decision.scopes);
        const idJag = await new SignJWT({ email: user.email, resource, client_id: opts.clientIdAtAudience?.[audience] ?? clientId, scope })
          .setProtectedHeader({ alg: "ES256", kid, typ: JWT_TYP_ID_JAG })
          .setJti(randomUUID())
          .setIssuer(issuer)
          .setSubject(user.sub)
          .setAudience(audience)
          .setIssuedAt()
          .setExpirationTime("5m")
          .sign(privateKey);
        return json(res, 200, {
          issued_token_type: TOKEN_TYPE_ID_JAG,
          access_token: idJag,
          token_type: "N_A",
          scope,
          expires_in: 300,
        });
      }

      return oauthError(res, 400, "unsupported_grant_type", `grant_type ${grantType} not supported`);
    }

    json(res, 404, { error: "not_found" });
  });

  return { ...running, directory };
}
