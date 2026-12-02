import { startAuthServer } from "./auth-server.ts";
import { stackUrls } from "./constants.ts";
import { CLIENT_REDIRECT_URI, IDP_CLIENT_ID, IDP_CLIENT_SECRET, startIdp } from "./idp.ts";
import { startMcpServer } from "./mcp-server.ts";
import { AS_CLIENTS } from "./auth-server.ts";
import type { OrgConfig } from "./client.ts";

export async function startStack(basePort = 4000) {
  const urls = stackUrls(basePort);
  const idp = await startIdp(urls);
  const as = await startAuthServer(urls);
  const mcp = await startMcpServer(urls);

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
