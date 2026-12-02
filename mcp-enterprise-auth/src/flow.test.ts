import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { SignJWT, generateKeyPair } from "jose";
import { AS_CLIENTS } from "./auth-server.ts";
import { EnterpriseAuthError, EnterpriseMcpClient } from "./client.ts";
import {
  GRANT_JWT_BEARER,
  GRANT_TOKEN_EXCHANGE,
  JWT_TYP_ID_JAG,
  PROTOCOL_VERSION,
  SCOPE_READ,
  SCOPE_WRITE,
  TOKEN_TYPE_ID_JAG,
  TOKEN_TYPE_ID_TOKEN,
} from "./constants.ts";
import { CLIENT_REDIRECT_URI, IDP_CLIENT_ID, IDP_CLIENT_SECRET, evaluatePolicy, seedDirectory } from "./idp.ts";
import { startStack } from "./stack.ts";

let stack: Awaited<ReturnType<typeof startStack>>;
before(async () => {
  stack = await startStack(5000);
});
after(() => stack.close());

async function form(url: string, body: Record<string, string>) {
  const r = await fetch(url, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(body) });
  return { status: r.status, body: await r.json() };
}

async function idTokenFor(sub: string): Promise<string> {
  const verifier = randomBytes(32).toString("base64url");
  const authz = new URL(`${stack.urls.idpIssuer}/authorize`);
  authz.search = new URLSearchParams({
    response_type: "code",
    client_id: IDP_CLIENT_ID,
    redirect_uri: CLIENT_REDIRECT_URI,
    scope: "openid",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    login_hint: sub,
  }).toString();
  const code = new URL((await fetch(authz, { redirect: "manual" })).headers.get("location")!).searchParams.get("code")!;
  const r = await form(`${stack.urls.idpIssuer}/token`, {
    grant_type: "authorization_code", code, redirect_uri: CLIENT_REDIRECT_URI, code_verifier: verifier,
    client_id: IDP_CLIENT_ID, client_secret: IDP_CLIENT_SECRET,
  });
  return r.body.id_token;
}

async function idJagFor(sub: string, scope = SCOPE_READ): Promise<string> {
  const r = await form(`${stack.urls.idpIssuer}/token`, {
    grant_type: GRANT_TOKEN_EXCHANGE, requested_token_type: TOKEN_TYPE_ID_JAG,
    audience: stack.urls.asIssuer, resource: stack.urls.mcpResource, scope,
    subject_token: await idTokenFor(sub), subject_token_type: TOKEN_TYPE_ID_TOKEN,
    client_id: IDP_CLIENT_ID, client_secret: IDP_CLIENT_SECRET,
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.access_token;
}

const redeem = (assertion: string, clientId = IDP_CLIENT_ID) =>
  form(`${stack.urls.asIssuer}/token`, { grant_type: GRANT_JWT_BEARER, assertion, client_id: clientId, client_secret: AS_CLIENTS[clientId]! });

describe("IdP policy", () => {
  const dir = seedDirectory(stackUrlsForPolicy());
  function stackUrlsForPolicy() {
    return { idpIssuer: "i", asIssuer: "as", mcpOrigin: "o", mcpResource: "r" };
  }
  const base = { clientId: IDP_CLIENT_ID, audience: "as", resource: "r" };

  test("down-scopes to what the user's groups allow", () => {
    const d = evaluatePolicy(dir, { ...base, user: dir.users.get("00u_bob")!, requested: new Set([SCOPE_READ, SCOPE_WRITE]) });
    assert.deepEqual(d.allowed && [...d.scopes], [SCOPE_READ]);
  });

  test("denies a user with no matching rule", () => {
    const d = evaluatePolicy(dir, { ...base, user: dir.users.get("00u_carol")!, requested: null });
    assert.equal(d.allowed, false);
  });

  test("denies a different MCP server even for an allowed group", () => {
    const d = evaluatePolicy(dir, { ...base, resource: "elsewhere", user: dir.users.get("00u_alice")!, requested: null });
    assert.equal(d.allowed, false);
  });
});

describe("authorization server", () => {
  test("redeems a valid ID-JAG for an audience-restricted access token", async () => {
    const r = await redeem(await idJagFor("00u_alice"));
    assert.equal(r.status, 200);
    assert.equal(r.body.scope, SCOPE_READ);
  });

  test("rejects a replayed ID-JAG", async () => {
    const jag = await idJagFor("00u_alice");
    assert.equal((await redeem(jag)).status, 200);
    const again = await redeem(jag);
    assert.equal(again.body.error, "invalid_grant");
    assert.match(again.body.error_description, /already used/);
  });

  test("rejects an ID-JAG presented by a client it was not issued to", async () => {
    const r = await redeem(await idJagFor("00u_alice"), "some-other-agent");
    assert.match(r.body.error_description, /different client/);
  });

  test("rejects an ID-JAG signed by an untrusted key", async () => {
    const { privateKey } = await generateKeyPair("ES256");
    const forged = await new SignJWT({ client_id: IDP_CLIENT_ID, resource: stack.urls.mcpResource, scope: `${SCOPE_READ} ${SCOPE_WRITE}` })
      .setProtectedHeader({ alg: "ES256", typ: JWT_TYP_ID_JAG, kid: "attacker" })
      .setIssuer(stack.urls.idpIssuer).setSubject("00u_mallory").setAudience(stack.urls.asIssuer)
      .setJti("x").setIssuedAt().setExpirationTime("5m").sign(privateKey);
    const r = await redeem(forged);
    assert.equal(r.body.error, "invalid_grant");
  });

  test("rejects an ID Token passed off as an ID-JAG", async () => {
    const r = await redeem(await idTokenFor("00u_alice"));
    assert.match(r.body.error_description, /typ must be/);
  });
});

describe("MCP server (2026-07-28 transport)", () => {
  const post = (headers: Record<string, string>, body: unknown) =>
    fetch(stack.urls.mcpResource, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers }, body: JSON.stringify(body) });
  const meta = { "io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION };

  test("401 points at protected resource metadata", async () => {
    const r = await post({ "mcp-protocol-version": PROTOCOL_VERSION, "mcp-method": "tools/list" }, { jsonrpc: "2.0", id: 1, method: "tools/list", params: { _meta: meta } });
    assert.equal(r.status, 401);
    assert.match(r.headers.get("www-authenticate")!, /resource_metadata="http:\/\/localhost:5200\/\.well-known\/oauth-protected-resource\/mcp"/);
  });

  test("rejects Mcp-Method that disagrees with the body", async () => {
    const r = await post({ "mcp-protocol-version": PROTOCOL_VERSION, "mcp-method": "tools/list" }, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "x", _meta: meta } });
    assert.equal((await r.json()).error.code, -32020);
  });

  test("rejects an unsupported protocol version", async () => {
    const r = await post({ "mcp-protocol-version": "2025-11-25", "mcp-method": "tools/list" }, { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} });
    assert.equal((await r.json()).error.code, -32022);
  });
});

describe("client end to end", () => {
  test("sales user creates a quote with no interactive authorization at the MCP server", async () => {
    const c = new EnterpriseMcpClient(stack.orgConfig);
    await c.login("00u_alice");
    const r = await c.callTool(stack.urls.mcpResource, "create_quote", { customer: "Acme", amount: 1 });
    assert.equal(r.resultType, "complete");
  });

  test("engineering user is stopped by IdP policy at step-up", async () => {
    const c = new EnterpriseMcpClient(stack.orgConfig);
    await c.login("00u_bob");
    await assert.rejects(c.callTool(stack.urls.mcpResource, "create_quote", { customer: "Acme", amount: 1 }), EnterpriseAuthError);
  });
});
