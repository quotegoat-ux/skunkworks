// End-to-end walkthrough. `npm run demo`
import { decodeJwt } from "jose";
import { EnterpriseAuthError, EnterpriseMcpClient, type TraceEvent } from "./client.ts";
import { describeFlags, loadFlags } from "./flags.ts";
import { startStack } from "./stack.ts";

const flags = loadFlags();
const stack = await startStack(Number(process.env.BASE_PORT ?? 4000), { flags });
const mcp = stack.urls.mcpResource;

const dim = (s: string) => `\x1b[2m${s}\x1b[0m`;
const bold = (s: string) => `\x1b[1m${s}\x1b[0m`;
const ok = (s: string) => console.log(`  \x1b[32m✓\x1b[0m ${s}`);
const no = (s: string) => console.log(`  \x1b[31m✗\x1b[0m ${s}`);

function claims(jwt: string, keys: string[]) {
  const c = decodeJwt(jwt) as Record<string, unknown>;
  return Object.fromEntries(keys.filter((k) => k in c).map((k) => [k, c[k]]));
}

function trace(e: TraceEvent) {
  const d = e.detail ?? {};
  switch (e.step) {
    case "sso.id_token":
      return console.log(dim(`    SSO done. ID Token ${JSON.stringify(claims(String(d.id_token), ["iss", "sub", "aud", "email"]))}`));
    case "mcp.401":
    case "mcp.403":
      return console.log(dim(`    MCP server -> HTTP ${e.step.slice(4)} ${JSON.stringify(d.challenge)}`));
    case "discovery":
      return console.log(dim(`    PRM + AS metadata: ${JSON.stringify(d)}`));
    case "idp.token_exchange":
      return console.log(dim(`    IdP token exchange: asked "${d.requested_scope}", granted "${d.granted_scope}"\n      ID-JAG ${JSON.stringify(claims(String(d.id_jag), ["iss", "sub", "aud", "resource", "client_id", "scope"]))}`));
    case "idp.token_exchange.denied":
      return console.log(dim(`    IdP token exchange denied: ${JSON.stringify(d)}`));
    case "as.jwt_bearer":
      return console.log(dim(`    AS jwt-bearer: ${d.account_link}\n      access token ${JSON.stringify(claims(String(d.access_token), ["iss", "sub", "aud", "scope"]))}`));
  }
}

async function attempt(label: string, fn: () => Promise<unknown>) {
  try {
    const r = (await fn()) as { structuredContent?: unknown } | undefined;
    ok(`${label} ${dim(JSON.stringify(r?.structuredContent ?? r))}`);
  } catch (e) {
    if (e instanceof EnterpriseAuthError) no(`${label}: ${e.message}`);
    else throw e;
  }
}

console.log(dim(`\nFlags: ${describeFlags(flags)}${stack.clientIdentity ? ` · client_id ${stack.clientIdentity.clientId}` : ""}`));
console.log(bold(`\nStack: IdP ${stack.urls.idpIssuer} | MCP AS ${stack.urls.asIssuer} | MCP server ${mcp}\n`));

{
  const client = new EnterpriseMcpClient(stack.orgConfig, trace);
  const d = await client.discover(mcp);
  console.log(bold("0. server/discover (unauthenticated)"));
  ok(`protocol ${d.supportedVersions}, extensions ${JSON.stringify(Object.keys(d.capabilities.extensions))}`);
}

console.log(bold("\n1. Alice, Sales: policy allows quotes:read + quotes:write"));
const alice = new EnterpriseMcpClient(stack.orgConfig, trace);
await alice.login("00u_alice");
await attempt("list_quotes", () => alice.callTool(mcp, "list_quotes", {}));
await attempt("create_quote", () => alice.callTool(mcp, "create_quote", { customer: "Umbrella", amount: 9900 }));

console.log(bold("\n2. Bob, Engineering: policy allows quotes:read only"));
const bob = new EnterpriseMcpClient(stack.orgConfig, trace);
await bob.login("00u_bob");
await attempt("list_quotes", () => bob.callTool(mcp, "list_quotes", {}));
await attempt("create_quote (step-up)", () => bob.callTool(mcp, "create_quote", { customer: "Hooli", amount: 1 }));

console.log(bold("\n3. Carol, Contractor: no policy for this MCP server"));
const carol = new EnterpriseMcpClient(stack.orgConfig, trace);
await carol.login("00u_carol");
await attempt("list_quotes", () => carol.callTool(mcp, "list_quotes", {}));

console.log(bold("\n4. Admin removes Alice from Sales in the IdP"));
stack.idp.directory.users.get("00u_alice")!.groups = [];
await attempt("list_quotes with cached access token", () => alice.callTool(mcp, "list_quotes", {}));
alice.forgetAccessToken(mcp);
await attempt("list_quotes after the token is gone", () => alice.callTool(mcp, "list_quotes", {}));
console.log(dim("    Revocation lands at the next token exchange, so keep AS access tokens short-lived."));

await stack.close();
