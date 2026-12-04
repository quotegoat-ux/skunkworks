import { AS_CLIENTS, startAuthServer } from "./auth-server.ts";
import { quotesResource, type ResourceDef } from "./catalog.ts";
import { startClientMetadataHost, type ClientIdentity } from "./client-metadata.ts";
import type { AsCredential, OrgConfig } from "./client.ts";
import { stackUrls, type StackUrls } from "./constants.ts";
import { DEFAULT_FLAGS, type Flags } from "./flags.ts";
import { CLIENT_REDIRECT_URI, IDP_CLIENT_ID, IDP_CLIENT_SECRET, seedDirectory, startIdp, type IdpDirectory } from "./idp.ts";
import { startMcpServer } from "./mcp-server.ts";

export interface StackOptions {
  flags?: Flags;
  resources?: ResourceDef[];
  directory?: (urls: StackUrls) => IdpDirectory;
}

export async function startStack(basePort = 4000, opts: StackOptions = {}) {
  const flags = opts.flags ?? DEFAULT_FLAGS;
  const urls = stackUrls(basePort);
  const resources = opts.resources ?? [quotesResource()];

  // flag cimdClientAuth: the client is identified at the MCP AS by its metadata document URL.
  const clientIdentity: ClientIdentity | undefined = flags.cimdClientAuth ? await startClientMetadataHost(urls.clientOrigin) : undefined;
  const asCredential: AsCredential = clientIdentity
    ? { kind: "private_key_jwt", clientId: clientIdentity.clientId, privateKey: clientIdentity.privateKey, kid: clientIdentity.kid }
    : { kind: "client_secret", clientId: IDP_CLIENT_ID, clientSecret: AS_CLIENTS[IDP_CLIENT_ID]! };

  const idp = await startIdp(urls, (opts.directory ?? seedDirectory)(urls), {
    clientIdAtAudience: clientIdentity ? { [urls.asIssuer]: clientIdentity.clientId } : {},
  });
  const as = await startAuthServer(urls, new Map(resources.map((r) => [urls.mcpOrigin + r.path, new Set(r.scopes)])), flags);
  const mcp = await startMcpServer(urls, resources);

  const orgConfig: OrgConfig = {
    idpIssuer: urls.idpIssuer,
    idpClientId: IDP_CLIENT_ID,
    idpClientSecret: IDP_CLIENT_SECRET,
    redirectUri: CLIENT_REDIRECT_URI,
    asCredentials: { [urls.asIssuer]: asCredential },
  };

  return {
    flags,
    urls,
    idp,
    as,
    mcp,
    clientIdentity,
    orgConfig,
    close: () => Promise.all([idp.close(), as.close(), mcp.close(), clientIdentity?.close()]),
  };
}
