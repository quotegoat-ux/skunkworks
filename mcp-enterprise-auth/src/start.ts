import { describeFlags, loadFlags } from "./flags.ts";
import { startStack } from "./stack.ts";

const flags = loadFlags();
const stack = await startStack(Number(process.env.BASE_PORT ?? 4000), { flags });
console.log("Flags                  ", describeFlags(flags));
console.log("Enterprise IdP         ", stack.urls.idpIssuer);
console.log("MCP authorization srv  ", stack.urls.asIssuer);
console.log("MCP server (resource)  ", stack.urls.mcpResource);
if (stack.clientIdentity) console.log("Client metadata doc    ", stack.clientIdentity.clientId);
console.log("Ctrl-C to stop.");
