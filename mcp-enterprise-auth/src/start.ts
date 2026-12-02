import { startStack } from "./stack.ts";

const stack = await startStack(Number(process.env.BASE_PORT ?? 4000));
console.log("Enterprise IdP         ", stack.urls.idpIssuer);
console.log("MCP authorization srv  ", stack.urls.asIssuer);
console.log("MCP server (resource)  ", stack.urls.mcpResource);
console.log("Ctrl-C to stop.");
