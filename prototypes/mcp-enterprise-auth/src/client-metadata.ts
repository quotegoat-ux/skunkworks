// flag cimdClientAuth: this whole module.
// The MCP client's identity as a Client ID Metadata Document: its client_id *is* the URL of this
// JSON document, so authorization servers need no pre-registration. The client proves it owns the
// document by signing a private_key_jwt client assertion with the key published here.
// (MCP 2026-07-28 prefers CIMD over Dynamic Client Registration; the extension allows it at §5.)

import { randomUUID } from "node:crypto";
import { SignJWT, exportJWK, generateKeyPair, type CryptoKey, type JWK } from "jose";
import { GRANT_JWT_BEARER, portOf } from "./constants.ts";
import { json, listen, type Running } from "./http.ts";

export const CLIENT_ASSERTION_TYPE = "urn:ietf:params:oauth:client-assertion-type:jwt-bearer";

export interface ClientIdentity extends Running {
  clientId: string;
  privateKey: CryptoKey;
  kid: string;
}

export async function startClientMetadataHost(origin: string): Promise<ClientIdentity> {
  const { privateKey, publicKey } = await generateKeyPair("ES256");
  const kid = `client-${randomUUID().slice(0, 8)}`;
  const jwk: JWK = { ...(await exportJWK(publicKey)), kid, alg: "ES256", use: "sig" };
  const clientId = `${origin}/client.json`;
  const doc = {
    client_id: clientId,
    client_name: "QuoteGoat agent",
    client_uri: origin,
    grant_types: [GRANT_JWT_BEARER],
    token_endpoint_auth_method: "private_key_jwt",
    jwks: { keys: [jwk] },
  };
  const running = await listen(portOf(origin), async (req, res, url) => {
    if (req.method === "GET" && url.pathname === "/client.json") return json(res, 200, doc, { "cache-control": "max-age=300" });
    json(res, 404, { error: "not_found" });
  });
  return { ...running, clientId, privateKey, kid };
}

/** RFC 7523 §2.2 client authentication assertion. */
export function clientAssertion(c: { clientId: string; privateKey: CryptoKey; kid: string }, audience: string): Promise<string> {
  return new SignJWT({})
    .setProtectedHeader({ alg: "ES256", kid: c.kid })
    .setIssuer(c.clientId)
    .setSubject(c.clientId)
    .setAudience(audience)
    .setJti(randomUUID())
    .setIssuedAt()
    .setExpirationTime("60s")
    .sign(c.privateKey);
}
