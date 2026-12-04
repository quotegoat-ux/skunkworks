// Flag cimdClientAuth, tested in both states.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { decodeJwt, generateKeyPair } from "jose";
import { CLIENT_ASSERTION_TYPE, clientAssertion } from "./client-metadata.ts";
import { EnterpriseMcpClient, type TraceEvent } from "./client.ts";
import { GRANT_JWT_BEARER } from "./constants.ts";
import { withFlags } from "./flags.ts";
import { startStack } from "./stack.ts";

const getJson = async (u: string) => (await fetch(u)).json();
const post = async (u: string, body: Record<string, string>) => {
  const r = await fetch(u, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(body) });
  return { status: r.status, body: await r.json() };
};

describe("flag on: client authenticates with its metadata document", () => {
  let stack: Awaited<ReturnType<typeof startStack>>;
  before(async () => (stack = await startStack(5500, { flags: withFlags({ cimdClientAuth: true }) })));
  after(() => stack.close());

  test("AS advertises CIMD and private_key_jwt", async () => {
    const m = await getJson(`${stack.urls.asIssuer}/.well-known/oauth-authorization-server`);
    assert.equal(m.client_id_metadata_document_supported, true);
    assert.ok(m.token_endpoint_auth_methods_supported.includes("private_key_jwt"));
  });

  test("end to end with no pre-registration; ID-JAG names the client by its CIMD URL", async () => {
    const events: TraceEvent[] = [];
    const c = new EnterpriseMcpClient(stack.orgConfig, (e) => events.push(e));
    await c.login("00u_alice");
    const r = await c.callTool(stack.urls.mcpResource, "create_quote", { customer: "Acme", amount: 1 });
    assert.equal(r.resultType, "complete");
    const jag = events.find((e) => e.step === "idp.token_exchange")!.detail!.id_jag as string;
    assert.equal(decodeJwt(jag).client_id, stack.clientIdentity!.clientId);
  });

  test("rejects an assertion signed by a key that is not in the document", async () => {
    const { privateKey } = await generateKeyPair("ES256");
    const forged = await clientAssertion({ clientId: stack.clientIdentity!.clientId, privateKey, kid: stack.clientIdentity!.kid }, stack.urls.asIssuer);
    const r = await post(`${stack.urls.asIssuer}/token`, {
      grant_type: GRANT_JWT_BEARER, assertion: "x", client_id: stack.clientIdentity!.clientId,
      client_assertion_type: CLIENT_ASSERTION_TYPE, client_assertion: forged,
    });
    assert.equal(r.status, 401);
    assert.equal(r.body.error, "invalid_client");
  });

  test("rejects a client_id that is not a fetchable https (or localhost) URL", async () => {
    const r = await post(`${stack.urls.asIssuer}/token`, {
      grant_type: GRANT_JWT_BEARER, assertion: "x", client_id: "http://evil.example/client.json",
      client_assertion_type: CLIENT_ASSERTION_TYPE, client_assertion: "x",
    });
    assert.match(r.body.error_description, /https URL/);
  });
});

describe("flag off: behavior is unchanged", () => {
  let stack: Awaited<ReturnType<typeof startStack>>;
  before(async () => (stack = await startStack(8100)));
  after(() => stack.close());

  test("AS does not advertise CIMD and refuses client assertions", async () => {
    const m = await getJson(`${stack.urls.asIssuer}/.well-known/oauth-authorization-server`);
    assert.equal(m.client_id_metadata_document_supported, undefined);
    const r = await post(`${stack.urls.asIssuer}/token`, { grant_type: GRANT_JWT_BEARER, assertion: "x", client_assertion_type: CLIENT_ASSERTION_TYPE, client_assertion: "x" });
    assert.match(r.body.error_description, /not enabled/);
  });

  test("client still uses its shared secret", () => {
    assert.equal(stack.clientIdentity, undefined);
    assert.equal(Object.values(stack.orgConfig.asCredentials)[0]!.kind, "client_secret");
  });
});
