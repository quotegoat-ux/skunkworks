// MCP Authorization Server (the "Resource Authorization Server" in ID-JAG terms).
// Accepts ID-JAGs from trusted enterprise IdPs via the RFC 7523 JWT bearer grant and
// issues access tokens audience-restricted to the MCP server (RFC 9068 JWT access tokens).
//
// It never shows the user a consent screen: the enterprise IdP already made the decision.

import { randomUUID } from "node:crypto";
import {
  SignJWT,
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

  const running = await listen(portOf(issuer), async (req, res, url) => {
    if (req.method === "GET" && url.pathname === "/.well-known/oauth-authorization-server") {
      return json(res, 200, {
        issuer,
        token_endpoint: `${issuer}/token`,
        jwks_uri: `${issuer}/jwks`,
        grant_types_supported: [GRANT_JWT_BEARER],
        // How a client learns this AS speaks the enterprise-managed profile (extension §6).
        authorization_grant_profiles_supported: [GRANT_PROFILE_ID_JAG],
        token_endpoint_auth_methods_supported: ["client_secret_basic", "client_secret_post"],
        scopes_supported: [...new Set([...resources.values()].flatMap((s) => [...s]))].sort(),
      });
    }

    if (req.method === "GET" && url.pathname === "/jwks") {
      return json(res, 200, { keys: [publicJwk] });
    }

    if (req.method === "POST" && url.pathname === "/token") {
      const form = await readForm(req);
      const clientId = authenticateClient(req, form, AS_CLIENTS);
      if (!clientId) return oauthError(res, 401, "invalid_client", "client authentication failed");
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
