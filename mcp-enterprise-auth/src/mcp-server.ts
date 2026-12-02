// MCP resource server speaking protocol revision 2026-07-28 over Streamable HTTP.
// Stateless: no initialize handshake, no Mcp-Session-Id. Every request carries its
// protocol version and client capabilities in `_meta`, and the transport mirrors
// the method in `Mcp-Method` / `Mcp-Name` headers.
//
// Hand-rolled on purpose so the auth surface is visible. A real server would use an SDK
// once SDKs ship 2026-07-28 support.

import type { ServerResponse } from "node:http";
import { createRemoteJWKSet, jwtVerify } from "jose";
import {
  EXT_ENTERPRISE_MANAGED_AUTH,
  JWT_TYP_ACCESS_TOKEN,
  PROTOCOL_VERSION,
  SCOPE_READ,
  SCOPE_WRITE,
  portOf,
  type StackUrls,
} from "./constants.ts";
import { json, listen, readBody, scopeSet, type Running } from "./http.ts";

const SERVER_INFO = { name: "quotegoat-quotes", version: "0.0.1" };

interface Tool {
  name: string;
  description: string;
  requiredScopes: string[];
  inputSchema: Record<string, unknown>;
  run(args: Record<string, unknown>, caller: Caller): unknown;
}

interface Caller {
  account: string;
  email: string;
  clientId: string;
  scopes: Set<string>;
}

interface Quote {
  id: string;
  customer: string;
  amount: number;
  createdBy: string;
}

interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: string | number;
  method: string;
  params?: { name?: string; arguments?: Record<string, unknown>; _meta?: Record<string, unknown> };
}

export async function startMcpServer(urls: StackUrls): Promise<Running> {
  const resource = urls.mcpResource;
  const prmUrl = `${urls.mcpOrigin}/.well-known/oauth-protected-resource/mcp`; // RFC 9728 path insertion
  const asJwks = createRemoteJWKSet(new URL(`${urls.asIssuer}/jwks`));

  const quotes: Quote[] = [
    { id: "q_1001", customer: "Initech", amount: 12500, createdBy: "seed" },
    { id: "q_1002", customer: "Globex", amount: 48000, createdBy: "seed" },
  ];

  const tools: Tool[] = [
    {
      name: "list_quotes",
      description: "List open sales quotes.",
      requiredScopes: [SCOPE_READ],
      inputSchema: { type: "object", properties: {} },
      run: () => ({ quotes }),
    },
    {
      name: "create_quote",
      description: "Create a sales quote for a customer.",
      requiredScopes: [SCOPE_WRITE],
      inputSchema: {
        type: "object",
        properties: { customer: { type: "string" }, amount: { type: "number" } },
        required: ["customer", "amount"],
      },
      run: (args, caller) => {
        const q: Quote = { id: `q_${1000 + quotes.length + 1}`, customer: String(args.customer), amount: Number(args.amount), createdBy: caller.email };
        quotes.push(q);
        return { quote: q };
      },
    },
  ];

  const challenge = (res: ServerResponse, status: 401 | 403, params: Record<string, string>) => {
    const header = Object.entries({ ...params, resource_metadata: prmUrl })
      .map(([k, v]) => `${k}="${v}"`)
      .join(", ");
    json(res, status, { error: params.error ?? "unauthorized" }, { "www-authenticate": `Bearer ${header}` });
  };

  const rpcError = (res: ServerResponse, http: number, id: JsonRpcRequest["id"], code: number, message: string, data?: unknown) =>
    json(res, http, { jsonrpc: "2.0", id: id ?? null, error: { code, message, data } });

  const result = (res: ServerResponse, id: JsonRpcRequest["id"], body: Record<string, unknown>) =>
    json(res, 200, {
      jsonrpc: "2.0",
      id,
      result: { resultType: "complete", ...body, _meta: { "io.modelcontextprotocol/serverInfo": SERVER_INFO } },
    });

  return listen(portOf(urls.mcpOrigin), async (req, res, url) => {
    if (req.method === "GET" && (url.pathname === "/.well-known/oauth-protected-resource/mcp" || url.pathname === "/.well-known/oauth-protected-resource")) {
      return json(res, 200, {
        resource,
        authorization_servers: [urls.asIssuer],
        scopes_supported: [SCOPE_READ],
        bearer_methods_supported: ["header"],
        resource_name: "QuoteGoat Quotes (sketch)",
      });
    }

    if (url.pathname !== "/mcp") return json(res, 404, { error: "not_found" });
    if (req.method !== "POST") return json(res, 405, { error: "method_not_allowed" }, { allow: "POST" });

    const msg = JSON.parse(await readBody(req)) as JsonRpcRequest;

    // --- transport-level checks (Streamable HTTP, 2026-07-28) ---
    const headerVersion = req.headers["mcp-protocol-version"];
    const metaVersion = msg.params?._meta?.["io.modelcontextprotocol/protocolVersion"];
    if (headerVersion !== PROTOCOL_VERSION || metaVersion !== PROTOCOL_VERSION) {
      return rpcError(res, 400, msg.id, -32022, "Unsupported protocol version", { supported: [PROTOCOL_VERSION], requested: metaVersion ?? headerVersion });
    }
    if (req.headers["mcp-method"] !== msg.method) {
      return rpcError(res, 400, msg.id, -32020, `Header mismatch: Mcp-Method '${req.headers["mcp-method"]}' vs body '${msg.method}'`);
    }
    if (msg.method === "tools/call" && req.headers["mcp-name"] !== msg.params?.name) {
      return rpcError(res, 400, msg.id, -32020, "Header mismatch: Mcp-Name");
    }
    if (msg.id === undefined) {
      res.writeHead(202);
      return void res.end();
    }

    // server/discover is public so a client can learn, before any auth, that this
    // server expects the enterprise-managed authorization extension.
    if (msg.method === "server/discover") {
      return result(res, msg.id, {
        supportedVersions: [PROTOCOL_VERSION],
        capabilities: { tools: {}, extensions: { [EXT_ENTERPRISE_MANAGED_AUTH]: {} } },
        instructions: "Sales quotes. Access is managed by your organization's identity provider.",
        ttlMs: 3_600_000,
        cacheScope: "public",
      });
    }

    // --- authorization (MCP 2026-07-28 basic/authorization) ---
    const auth = req.headers.authorization;
    if (!auth?.startsWith("Bearer ")) return challenge(res, 401, { scope: SCOPE_READ });
    let caller: Caller;
    try {
      const { payload } = await jwtVerify(auth.slice(7), asJwks, { issuer: urls.asIssuer, audience: resource, typ: JWT_TYP_ACCESS_TOKEN });
      caller = { account: payload.sub!, email: String(payload.email), clientId: String(payload.client_id), scopes: scopeSet(String(payload.scope ?? "")) };
    } catch (e) {
      return challenge(res, 401, { error: "invalid_token", error_description: (e as Error).message, scope: SCOPE_READ });
    }

    switch (msg.method) {
      case "tools/list":
        return result(res, msg.id, {
          tools: tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
          ttlMs: 60_000,
          cacheScope: "public",
        });

      case "tools/call": {
        const tool = tools.find((t) => t.name === msg.params?.name);
        if (!tool) return rpcError(res, 200, msg.id, -32602, `Unknown tool ${msg.params?.name}`);
        const missing = tool.requiredScopes.filter((s) => !caller.scopes.has(s));
        if (missing.length) {
          // Step-up signal: every scope this call needs, in one challenge. The client unions it with what it has.
          return challenge(res, 403, { error: "insufficient_scope", scope: tool.requiredScopes.join(" ") });
        }
        const out = tool.run(msg.params?.arguments ?? {}, caller);
        return result(res, msg.id, {
          content: [{ type: "text", text: JSON.stringify(out) }],
          structuredContent: out,
          isError: false,
        });
      }

      default:
        return rpcError(res, 404, msg.id, -32601, `Method not found: ${msg.method}`);
    }
  });
}
