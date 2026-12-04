// MCP client with Enterprise-Managed Authorization.
//
//   login()     OIDC SSO with the enterprise IdP, keep the ID Token
//   callTool()  on 401/403 from the MCP server: discover AS -> Token Exchange at IdP (ID-JAG)
//               -> JWT bearer grant at AS -> retry. The user is never sent to the MCP AS.

import { createHash, randomBytes } from "node:crypto";
import {
  EXT_ENTERPRISE_MANAGED_AUTH,
  GRANT_JWT_BEARER,
  GRANT_PROFILE_ID_JAG,
  GRANT_TOKEN_EXCHANGE,
  PROTOCOL_VERSION,
  TOKEN_TYPE_ID_JAG,
  TOKEN_TYPE_ID_TOKEN,
} from "./constants.ts";
import { CLIENT_ASSERTION_TYPE, clientAssertion } from "./client-metadata.ts";
import { scopeSet, scopeString } from "./http.ts";
import type { CryptoKey } from "jose";

/** Org-level settings an admin pushes to the client (extension: "support organization configuration"). */
export interface OrgConfig {
  idpIssuer: string;
  idpClientId: string;
  idpClientSecret: string;
  redirectUri: string;
  /** Client credentials per MCP authorization server, keyed by AS issuer (SEP-2352). */
  asCredentials: Record<string, AsCredential>;
}

export type AsCredential =
  | { kind: "client_secret"; clientId: string; clientSecret: string }
  /** flag cimdClientAuth: clientId is the URL of our Client ID Metadata Document. */
  | { kind: "private_key_jwt"; clientId: string; privateKey: CryptoKey; kid: string };

export type TraceEvent = { step: string; detail?: Record<string, unknown> };

export class EnterpriseAuthError extends Error {
  constructor(message: string, readonly oauth?: { error: string; error_description?: string }) {
    super(message);
  }
}

interface ServerAuthState {
  resource: string;
  asIssuer: string;
  asTokenEndpoint: string;
  cimdSupported: boolean;
  accessToken?: string;
  scopes: Set<string>;
}

const CLIENT_INFO = { name: "quotegoat-agent", version: "0.0.1" };

export class EnterpriseMcpClient {
  private idToken?: string;
  private servers = new Map<string, ServerAuthState>();
  private nextId = 1;

  constructor(
    private readonly org: OrgConfig,
    private readonly trace: (e: TraceEvent) => void = () => {},
  ) {}

  // ---------- 1. SSO ----------

  async login(loginHint: string): Promise<void> {
    const oidc = await getJson(`${this.org.idpIssuer}/.well-known/openid-configuration`);
    const verifier = randomBytes(32).toString("base64url");
    const state = randomBytes(8).toString("hex");
    const authz = new URL(oidc.authorization_endpoint);
    authz.search = new URLSearchParams({
      response_type: "code",
      client_id: this.org.idpClientId,
      redirect_uri: this.org.redirectUri,
      scope: "openid email profile",
      state,
      code_challenge: createHash("sha256").update(verifier).digest("base64url"),
      code_challenge_method: "S256",
      login_hint: loginHint, // demo stand-in for the browser login page
    }).toString();

    this.trace({ step: "sso.redirect", detail: { to: authz.origin + authz.pathname } });
    const r = await fetch(authz, { redirect: "manual" });
    if (r.status !== 302) throw new EnterpriseAuthError("SSO failed", await r.json());
    const cb = new URL(r.headers.get("location")!);
    if (cb.searchParams.get("state") !== state) throw new EnterpriseAuthError("state mismatch");
    if (cb.searchParams.get("iss") !== oidc.issuer) throw new EnterpriseAuthError("iss mismatch (RFC 9207)");

    const tok = await postForm(oidc.token_endpoint, {
      grant_type: "authorization_code",
      code: cb.searchParams.get("code")!,
      redirect_uri: this.org.redirectUri,
      code_verifier: verifier,
      client_id: this.org.idpClientId,
      client_secret: this.org.idpClientSecret,
    });
    if (!tok.ok) throw new EnterpriseAuthError("SSO token request failed", tok.body);
    this.idToken = tok.body.id_token;
    this.trace({ step: "sso.id_token", detail: { id_token: this.idToken } });
  }

  // ---------- 2. MCP calls ----------

  async discover(mcpUrl: string) {
    return (await this.rpc(mcpUrl, "server/discover", {})).body.result;
  }

  async listTools(mcpUrl: string) {
    return (await this.authedRpc(mcpUrl, "tools/list", {})).result;
  }

  async callTool(mcpUrl: string, name: string, args: Record<string, unknown>) {
    return (await this.authedRpc(mcpUrl, "tools/call", { name, arguments: args })).result;
  }

  /** Drop the cached access token, e.g. to show what happens after an admin change. */
  forgetAccessToken(mcpUrl: string) {
    const s = this.servers.get(mcpUrl);
    if (s) s.accessToken = undefined;
  }

  private async authedRpc(mcpUrl: string, method: string, params: Record<string, unknown>) {
    // Up to two auth rounds: 401 (no token) then 403 (step-up), then the call that succeeds.
    for (let attempt = 0; attempt < 3; attempt++) {
      const state = this.servers.get(mcpUrl);
      const r = await this.rpc(mcpUrl, method, params, state?.accessToken);
      if (r.status === 200) return r.body;

      const challenge = parseWwwAuthenticate(r.headers.get("www-authenticate"));
      if ((r.status !== 401 && r.status !== 403) || !challenge) {
        throw new EnterpriseAuthError(`MCP ${method} failed: HTTP ${r.status} ${JSON.stringify(r.body)}`);
      }
      this.trace({ step: `mcp.${r.status}`, detail: { method, challenge } });

      const s = state ?? (await this.discoverAuthorization(mcpUrl, challenge.resource_metadata));
      // Scope accumulation is the client's job: union what we have with what the challenge needs.
      const wanted = new Set([...s.scopes, ...scopeSet(challenge.scope)]);
      if (r.status === 403 && [...wanted].every((x) => s.scopes.has(x))) {
        throw new EnterpriseAuthError(`insufficient_scope for ${method}; enterprise policy does not grant ${challenge.scope}`);
      }
      await this.obtainAccessToken(s, wanted);
      if (r.status === 403 && ![...scopeSet(challenge.scope)].every((x) => s.scopes.has(x))) {
        throw new EnterpriseAuthError(`enterprise policy granted only "${scopeString(s.scopes)}"; ${method} needs "${challenge.scope}"`);
      }
    }
    throw new EnterpriseAuthError(`MCP ${method} still unauthorized after token refresh`);
  }

  /** RFC 9728 -> RFC 8414, then check the AS supports the ID-JAG grant profile. */
  private async discoverAuthorization(mcpUrl: string, prmUrl: string): Promise<ServerAuthState> {
    const prm = await getJson(prmUrl);
    const asIssuer: string = prm.authorization_servers[0];
    const asMeta = await getJson(`${asIssuer}/.well-known/oauth-authorization-server`);
    this.trace({ step: "discovery", detail: { resource: prm.resource, authorization_server: asIssuer, authorization_grant_profiles_supported: asMeta.authorization_grant_profiles_supported } });
    if (asMeta.issuer !== asIssuer) throw new EnterpriseAuthError("AS metadata issuer mismatch");
    if (!asMeta.authorization_grant_profiles_supported?.includes(GRANT_PROFILE_ID_JAG)) {
      throw new EnterpriseAuthError("AS does not support enterprise-managed authorization; would fall back to interactive OAuth");
    }
    const state: ServerAuthState = { resource: prm.resource, asIssuer, asTokenEndpoint: asMeta.token_endpoint, cimdSupported: asMeta.client_id_metadata_document_supported === true, scopes: new Set() };
    this.servers.set(mcpUrl, state);
    return state;
  }

  private async obtainAccessToken(s: ServerAuthState, scopes: Set<string>): Promise<void> {
    if (!this.idToken) throw new EnterpriseAuthError("not signed in to the enterprise IdP");

    // Token Exchange at the IdP: ID Token -> ID-JAG. This is where enterprise policy runs.
    const exch = await postForm(`${this.org.idpIssuer}/token`, {
      grant_type: GRANT_TOKEN_EXCHANGE,
      requested_token_type: TOKEN_TYPE_ID_JAG,
      audience: s.asIssuer,
      resource: s.resource,
      scope: scopeString(scopes),
      subject_token: this.idToken,
      subject_token_type: TOKEN_TYPE_ID_TOKEN,
      client_id: this.org.idpClientId,
      client_secret: this.org.idpClientSecret,
    });
    if (!exch.ok) {
      this.trace({ step: "idp.token_exchange.denied", detail: exch.body });
      throw new EnterpriseAuthError(`IdP refused the ID-JAG: ${exch.body.error_description}`, exch.body);
    }
    this.trace({ step: "idp.token_exchange", detail: { requested_scope: scopeString(scopes), granted_scope: exch.body.scope, id_jag: exch.body.access_token } });

    // JWT bearer grant at the MCP AS: ID-JAG -> access token. No browser, no consent screen.
    const creds = this.org.asCredentials[s.asIssuer];
    if (!creds) throw new EnterpriseAuthError(`no client registration for ${s.asIssuer}`);
    const at = await postForm(s.asTokenEndpoint, {
      grant_type: GRANT_JWT_BEARER,
      assertion: exch.body.access_token,
      ...(await this.clientAuth(creds, s)),
    });
    if (!at.ok) throw new EnterpriseAuthError(`AS refused the ID-JAG: ${at.body.error_description}`, at.body);
    s.accessToken = at.body.access_token;
    s.scopes = scopeSet(at.body.scope);
    this.trace({ step: "as.jwt_bearer", detail: { scope: at.body.scope, account_link: at.headers.get("x-demo-account-link"), access_token: at.body.access_token } });
  }

  private async clientAuth(creds: AsCredential, s: ServerAuthState): Promise<Record<string, string>> {
    if (creds.kind === "client_secret") return { client_id: creds.clientId, client_secret: creds.clientSecret };
    if (!s.cimdSupported) throw new EnterpriseAuthError(`${s.asIssuer} does not accept Client ID Metadata Documents`);
    return { client_id: creds.clientId, client_assertion_type: CLIENT_ASSERTION_TYPE, client_assertion: await clientAssertion(creds, s.asIssuer) };
  }

  private async rpc(mcpUrl: string, method: string, params: Record<string, unknown>, accessToken?: string) {
    const body = {
      jsonrpc: "2.0",
      id: this.nextId++,
      method,
      params: {
        ...params,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION,
          "io.modelcontextprotocol/clientInfo": CLIENT_INFO,
          "io.modelcontextprotocol/clientCapabilities": { extensions: { [EXT_ENTERPRISE_MANAGED_AUTH]: {} } },
        },
      },
    };
    const headers: Record<string, string> = {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": PROTOCOL_VERSION,
      "mcp-method": method,
    };
    if (typeof params.name === "string") headers["mcp-name"] = params.name;
    if (accessToken) headers.authorization = `Bearer ${accessToken}`;
    const r = await fetch(mcpUrl, { method: "POST", headers, body: JSON.stringify(body) });
    return { status: r.status, headers: r.headers, body: await r.json() };
  }
}

// ---------- helpers ----------

async function getJson(url: string) {
  const r = await fetch(url);
  if (!r.ok) throw new EnterpriseAuthError(`GET ${url} -> ${r.status}`);
  return r.json();
}

async function postForm(url: string, form: Record<string, string>) {
  const r = await fetch(url, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(form) });
  return { ok: r.ok, headers: r.headers, body: await r.json() };
}

export function parseWwwAuthenticate(h: string | null): Record<string, string> & { resource_metadata: string } | null {
  if (!h?.startsWith("Bearer ")) return null;
  const out: Record<string, string> = {};
  for (const m of h.slice(7).matchAll(/(\w+)="([^"]*)"/g)) out[m[1]!] = m[2]!;
  return out.resource_metadata ? (out as Record<string, string> & { resource_metadata: string }) : null;
}
