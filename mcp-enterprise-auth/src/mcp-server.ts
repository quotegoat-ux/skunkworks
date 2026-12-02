// MCP resource server speaking protocol revision 2026-07-28 over Streamable HTTP.
// Stateless: no initialize handshake, no Mcp-Session-Id. Every request carries its
// protocol version and client capabilities in `_meta`, and the transport mirrors
// the method in `Mcp-Method` / `Mcp-Name` headers.
//
// Hand-rolled on purpose so the auth surface is visible. A real server would use an SDK
// once SDKs ship 2026-07-28 support.

import type { ServerResponse } from "node:http";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { quotesResource, type Caller, type ResourceDef } from "./catalog.ts";
import { EXT_ENTERPRISE_MANAGED_AUTH, JWT_TYP_ACCESS_TOKEN, PROTOCOL_VERSION, portOf, type StackUrls } from "./constants.ts";
import { json, listen, readBody, scopeSet, type Running } from "./http.ts";

const SERVER_INFO = { name: "quotegoat-mcp", version: "0.0.1" };

interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: string | number;
  method: string;
  params?: { name?: string; arguments?: Record<string, unknown>; _meta?: Record<string, unknown> };
}

const PRM_PREFIX = "/.well-known/oauth-protected-resource"; // RFC 9728 path insertion

export async function startMcpServer(urls: StackUrls, resources: ResourceDef[] = [quotesResource()]): Promise<Running> {
  const asJwks = createRemoteJWKSet(new URL(`${urls.asIssuer}/jwks`));
  const byPath = new Map(resources.map((r) => [r.path, r]));

  const challenge = (res: ServerResponse, def: ResourceDef, status: 401 | 403, params: Record<string, string>) => {
    const header = Object.entries({ ...params, resource_metadata: `${urls.mcpOrigin}${PRM_PREFIX}${def.path}` })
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
    if (req.method === "GET" && url.pathname.startsWith(PRM_PREFIX)) {
      const prmFor = byPath.get(url.pathname.slice(PRM_PREFIX.length) || "/mcp");
      if (!prmFor) return json(res, 404, { error: "not_found" });
      return json(res, 200, {
        resource: urls.mcpOrigin + prmFor.path,
        authorization_servers: [urls.asIssuer],
        scopes_supported: prmFor.baseScopes,
        bearer_methods_supported: ["header"],
        resource_name: prmFor.name,
      });
    }

    const def = byPath.get(url.pathname);
    if (!def) return json(res, 404, { error: "not_found" });
    const resource = urls.mcpOrigin + def.path;
    const tools = def.tools;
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
        instructions: `${def.name}. Access is managed by your organization's identity provider.`,
        ttlMs: 3_600_000,
        cacheScope: "public",
      });
    }

    // --- authorization (MCP 2026-07-28 basic/authorization) ---
    const auth = req.headers.authorization;
    if (!auth?.startsWith("Bearer ")) return challenge(res, def, 401, { scope: def.baseScopes.join(" ") });
    let caller: Caller;
    try {
      const { payload } = await jwtVerify(auth.slice(7), asJwks, { issuer: urls.asIssuer, audience: resource, typ: JWT_TYP_ACCESS_TOKEN });
      caller = { account: payload.sub!, email: String(payload.email), clientId: String(payload.client_id), scopes: scopeSet(String(payload.scope ?? "")) };
    } catch (e) {
      return challenge(res, def, 401, { error: "invalid_token", error_description: (e as Error).message, scope: def.baseScopes.join(" ") });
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
          return challenge(res, def, 403, { error: "insufficient_scope", scope: tool.requiredScopes.join(" ") });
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
