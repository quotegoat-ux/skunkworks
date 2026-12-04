// MCP Authorization Server (the "Resource Authorization Server" in ID-JAG terms).
// Accepts ID-JAGs from trusted enterprise IdPs via the RFC 7523 JWT bearer grant and
// issues access tokens audience-restricted to the MCP server (RFC 9068 JWT access tokens).
//
// It never shows the user a consent screen: the enterprise IdP already made the decision.

import { randomUUID } from "node:crypto";
import {
  SignJWT,
  createLocalJWKSet,
  createRemoteJWKSet,
  decodeJwt,
  decodeProtectedHeader,
  exportJWK,
  generateKeyPair,
  jwtVerify,
  type JWK,
  type JWTPayload,
} from "jose";
import {
  GRANT_JWT_BEARER,
  GRANT_PROFILE_ID_JAG,
  JWT_TYP_ACCESS_TOKEN,
  JWT_TYP_ID_JAG,
  SCOPE_READ,
  SCOPE_WRITE,
  portOf,
  type StackUrls,
} from "./constants.ts";
import { CLIENT_ASSERTION_TYPE } from "./client-metadata.ts";
import { DEFAULT_FLAGS, type Flags } from "./flags.ts";
import { authenticateClient, intersect, json, listen, oauthError, readForm, scopeSet, scopeString, type Running } from "./http.ts";

/** MCP clients registered with this AS. Credentials are keyed by this AS's issuer (SEP-2352). */
export const AS_CLIENTS: Record<string, string> = {
  "quotegoat-agent": "as-secret-for-quotegoat-agent",
  "some-other-agent": "as-secret-for-some-other-agent",
};

/** An account in the MCP server's own system. */
export interface Account {
  id: string;
  email: string;
  links: string[]; // "<idp issuer>|<sub>"
}

export interface AuthServer extends Running {
  accounts: Map<string, Account>;
}

export async function startAuthServer(
  urls: StackUrls,
  resources = new Map([[urls.mcpResource, new Set([SCOPE_READ, SCOPE_WRITE])]]),
  flags: Flags = DEFAULT_FLAGS,
): Promise<AuthServer> {
  const issuer = urls.asIssuer;
  const { privateKey, publicKey } = await generateKeyPair("ES256");
  const kid = `as-${randomUUID().slice(0, 8)}`;
  const publicJwk: JWK = { ...(await exportJWK(publicKey)), kid, alg: "ES256", use: "sig" };

  // Per-tenant trust: which enterprise IdPs this AS accepts ID-JAGs from.
  const trustedIssuers = new Map([[urls.idpIssuer, createRemoteJWKSet(new URL(`${urls.idpIssuer}/jwks`))]]);
  const defaultResource = [...resources.keys()][0]!;

  // Alice had an account before the org turned on enterprise-managed auth.
  const accounts = new Map<string, Account>([["acct_legacy_7f3", { id: "acct_legacy_7f3", email: "alice@acme.example", links: [] }]]);
  const seenJti = new Map<string, number>(); // replay protection until exp

  function linkAccount(iss: string, sub: string, email: string | undefined): { account: Account; how: string } {
    const key = `${iss}|${sub}`;
    for (const a of accounts.values()) if (a.links.includes(key)) return { account: a, how: "existing link (iss+sub)" };
    // Fall back to email only to adopt accounts that predate enterprise auth.
    if (email) {
      for (const a of accounts.values()) {
        if (a.email === email && a.links.length === 0) {
          a.links.push(key);
          return { account: a, how: "linked pre-existing account by email" };
        }
      }
    }
    const account: Account = { id: `acct_${randomUUID().slice(0, 6)}`, email: email ?? "", links: [key] };
    accounts.set(account.id, account);
    return { account, how: "provisioned new account (JIT)" };
  }

  // flag cimdClientAuth: Client ID Metadata Documents + private_key_jwt ----
  const seenClientJti = new Map<string, number>();
  const cimdCache = new Map<string, { doc: Record<string, any>; until: number }>();

  async function fetchClientMetadata(clientId: string): Promise<Record<string, any>> {
    const u = new URL(clientId);
    // Spec requires https. The sketch also allows http on localhost so it runs without TLS.
    if (u.protocol !== "https:" && !(u.protocol === "http:" && u.hostname === "localhost")) throw new Error("client_id must be an https URL");
    const hit = cimdCache.get(clientId);
    if (hit && hit.until > Date.now()) return hit.doc;
    const r = await fetch(u, { redirect: "error", signal: AbortSignal.timeout(3000) });
    if (!r.ok) throw new Error(`metadata document returned ${r.status}`);
    const text = await r.text();
    if (text.length > 5_000) throw new Error("metadata document too large");
    const doc = JSON.parse(text);
    if (doc.client_id !== clientId) throw new Error("metadata client_id does not match the URL it was fetched from");
    if (doc.token_endpoint_auth_method !== "private_key_jwt" || !doc.jwks?.keys?.length) throw new Error("metadata must declare private_key_jwt with inline jwks");
    cimdCache.set(clientId, { doc, until: Date.now() + 5 * 60_000 });
    return doc;
  }

  async function authenticateCimdClient(form: URLSearchParams): Promise<string> {
    if (form.get("client_assertion_type") !== CLIENT_ASSERTION_TYPE) throw new Error("unsupported client_assertion_type");
    const clientId = form.get("client_id") ?? decodeJwt(form.get("client_assertion") ?? "").iss ?? "";
    const doc = await fetchClientMetadata(clientId);
    const { payload } = await jwtVerify(form.get("client_assertion") ?? "", createLocalJWKSet(doc.jwks), {
      issuer: clientId,
      subject: clientId,
      audience: [issuer, `${issuer}/token`],
      requiredClaims: ["jti", "exp"],
    });
    if (seenClientJti.has(payload.jti!)) throw new Error("client assertion replayed");
    seenClientJti.set(payload.jti!, payload.exp!);
    return clientId;
  }

  async function authenticate(req: Parameters<typeof authenticateClient>[0], form: URLSearchParams): Promise<{ clientId: string } | { error: string }> {
    if (form.has("client_assertion")) {
      if (!flags.cimdClientAuth) return { error: "private_key_jwt is not enabled" };
      try {
        return { clientId: await authenticateCimdClient(form) };
      } catch (e) {
        return { error: `client authentication failed: ${(e as Error).message}` };
      }
    }
    const clientId = authenticateClient(req, form, AS_CLIENTS);
    return clientId ? { clientId } : { error: "client authentication failed" };
  }

  const running = await listen(portOf(issuer), async (req, res, url) => {
    if (req.method === "GET" && url.pathname === "/.well-known/oauth-authorization-server") {
      return json(res, 200, {
        issuer,
        token_endpoint: `${issuer}/token`,
        jwks_uri: `${issuer}/jwks`,
        grant_types_supported: [GRANT_JWT_BEARER],
        // How a client learns this AS speaks the enterprise-managed profile (extension §6).
        authorization_grant_profiles_supported: [GRANT_PROFILE_ID_JAG],
        token_endpoint_auth_methods_supported: ["client_secret_basic", "client_secret_post", ...(flags.cimdClientAuth ? ["private_key_jwt"] : [])],
        ...(flags.cimdClientAuth ? { client_id_metadata_document_supported: true, token_endpoint_auth_signing_alg_values_supported: ["ES256"] } : {}),
        scopes_supported: [...new Set([...resources.values()].flatMap((s) => [...s]))].sort(),
      });
    }

    if (req.method === "GET" && url.pathname === "/jwks") {
      return json(res, 200, { keys: [publicJwk] });
    }

    if (req.method === "POST" && url.pathname === "/token") {
      const form = await readForm(req);
      const auth = await authenticate(req, form);
      if ("error" in auth) return oauthError(res, 401, "invalid_client", auth.error);
      const clientId = auth.clientId;
      if (form.get("grant_type") !== GRANT_JWT_BEARER) {
        return oauthError(res, 400, "unsupported_grant_type", "only the jwt-bearer grant (ID-JAG) is supported");
      }

      // draft-ietf-oauth-identity-assertion-authz-grant §4.4.1
      const assertion = form.get("assertion") ?? "";
      let claims: JWTPayload & { client_id?: string; resource?: string; scope?: string; email?: string };
      try {
        const unverifiedIss = decodeJwt(assertion).iss ?? "";
        const jwks = trustedIssuers.get(unverifiedIss);
        if (!jwks) throw new Error(`issuer ${unverifiedIss} is not a trusted enterprise IdP`);
        if (decodeProtectedHeader(assertion).typ !== JWT_TYP_ID_JAG) throw new Error(`typ must be ${JWT_TYP_ID_JAG}`);
        ({ payload: claims } = await jwtVerify(assertion, jwks, {
          issuer: unverifiedIss,
          audience: issuer,
          typ: JWT_TYP_ID_JAG,
          requiredClaims: ["sub", "jti", "exp", "iat", "client_id"],
        }));
      } catch (e) {
        return oauthError(res, 400, "invalid_grant", `ID-JAG rejected: ${(e as Error).message}`);
      }

      if (claims.client_id !== clientId) {
        return oauthError(res, 400, "invalid_grant", "ID-JAG was issued to a different client");
      }
      if (seenJti.has(claims.jti!)) return oauthError(res, 400, "invalid_grant", "ID-JAG already used");
      seenJti.set(claims.jti!, claims.exp!);

      const resource = claims.resource ?? defaultResource;
      const resourceScopes = resources.get(resource);
      if (!resourceScopes) return oauthError(res, 400, "invalid_target", "unknown resource");

      const scopes = intersect(scopeSet(claims.scope), resourceScopes);
      const { account, how } = linkAccount(claims.iss!, claims.sub!, claims.email);

      const accessToken = await new SignJWT({ client_id: clientId, scope: scopeString(scopes), email: account.email })
        .setProtectedHeader({ alg: "ES256", kid, typ: JWT_TYP_ACCESS_TOKEN })
        .setIssuer(issuer)
        .setSubject(account.id)
        .setAudience(resource) // extension §5.1: MUST be audience-restricted to the MCP server
        .setJti(randomUUID())
        .setIssuedAt()
        .setExpirationTime("10m")
        .sign(privateKey);

      return json(
        res,
        200,
        { token_type: "Bearer", access_token: accessToken, expires_in: 600, scope: scopeString(scopes) },
        { "x-demo-account-link": how },
      );
    }

    json(res, 404, { error: "not_found" });
  });

  return { ...running, accounts };
}
