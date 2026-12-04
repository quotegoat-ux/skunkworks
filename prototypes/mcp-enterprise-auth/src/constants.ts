// Identifiers from MCP 2026-07-28, the Enterprise-Managed Authorization extension,
// and draft-ietf-oauth-identity-assertion-authz-grant (ID-JAG).

export const PROTOCOL_VERSION = "2026-07-28";
export const EXT_ENTERPRISE_MANAGED_AUTH = "io.modelcontextprotocol/enterprise-managed-authorization";

export const GRANT_TOKEN_EXCHANGE = "urn:ietf:params:oauth:grant-type:token-exchange";
export const GRANT_JWT_BEARER = "urn:ietf:params:oauth:grant-type:jwt-bearer";
export const GRANT_PROFILE_ID_JAG = "urn:ietf:params:oauth:grant-profile:id-jag";
export const TOKEN_TYPE_ID_JAG = "urn:ietf:params:oauth:token-type:id-jag";
export const TOKEN_TYPE_ID_TOKEN = "urn:ietf:params:oauth:token-type:id_token";
export const JWT_TYP_ID_JAG = "oauth-id-jag+jwt";
export const JWT_TYP_ACCESS_TOKEN = "at+jwt";

export const SCOPE_READ = "quotes:read";
export const SCOPE_WRITE = "quotes:write";

/** One local stack: IdP, MCP authorization server, MCP resource server. */
export interface StackUrls {
  idpIssuer: string;
  asIssuer: string;
  mcpOrigin: string;
  /** RFC 9728 resource identifier of the MCP server. */
  mcpResource: string;
  /** Where the MCP client publishes its Client ID Metadata Document (flag cimdClientAuth). */
  clientOrigin: string;
}

export function stackUrls(basePort: number): StackUrls {
  const mcpOrigin = `http://localhost:${basePort + 200}`;
  return {
    idpIssuer: `http://localhost:${basePort}`,
    asIssuer: `http://localhost:${basePort + 100}`,
    mcpOrigin,
    mcpResource: `${mcpOrigin}/mcp`,
    clientOrigin: `http://localhost:${basePort + 300}`,
  };
}

export function portOf(url: string): number {
  return Number(new URL(url).port);
}
