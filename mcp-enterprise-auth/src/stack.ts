import { AS_CLIENTS, startAuthServer } from "./auth-server.ts";
import { quotesResource, type ResourceDef } from "./catalog.ts";
import { stackUrls, type StackUrls } from "./constants.ts";
import { CLIENT_REDIRECT_URI, IDP_CLIENT_ID, IDP_CLIENT_SECRET, seedDirectory, startIdp, type IdpDirectory } from "./idp.ts";
import { startMcpServer } from "./mcp-server.ts";
import type { OrgConfig } from "./client.ts";

export interface StackOptions {
  resources?: ResourceDef[];
  directory?: (urls: StackUrls) => IdpDirectory;
}

export async function startStack(basePort = 4000, opts: StackOptions = {}) {
  const urls = stackUrls(basePort);
  const resources = opts.resources ?? [quotesResource()];
  const idp = await startIdp(urls, (opts.directory ?? seedDirectory)(urls));
  const as = await startAuthServer(urls, new Map(resources.map((r) => [urls.mcpOrigin + r.path, new Set(r.scopes)])));
  const mcp = await startMcpServer(urls, resources);

  const orgConfig: OrgConfig = {
    idpIssuer: urls.idpIssuer,
    idpClientId: IDP_CLIENT_ID,
    idpClientSecret: IDP_CLIENT_SECRET,
    redirectUri: CLIENT_REDIRECT_URI,
    asCredentials: { [urls.asIssuer]: { clientId: IDP_CLIENT_ID, clientSecret: AS_CLIENTS[IDP_CLIENT_ID]! } },
  };

  return {
    urls,
    idp,
    as,
    mcp,
    orgConfig,
    close: () => Promise.all([idp.close(), as.close(), mcp.close()]),
  };
}
