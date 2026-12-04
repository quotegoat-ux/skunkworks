# MCP enterprise-managed authorization (sketch)

A working, in-memory prototype of an MCP server protected by the
[Enterprise-Managed Authorization extension](https://modelcontextprotocol.io/extensions/auth/enterprise-managed-authorization)
(`io.modelcontextprotocol/enterprise-managed-authorization`, revision 2026-07-28), speaking MCP protocol
revision **2026-07-28**.

The point: an employee signs in to the MCP client once with corporate SSO. After that, the client gets
access tokens for MCP servers with no browser redirect and no consent screen. The enterprise IdP decides,
per user, client, server and scope, whether the client gets a token.

```
pnpm install      # once, from the repo root
pnpm demo         # starts all three servers, runs four scenarios, prints every token's claims
pnpm test         # policy, ID-JAG validation, 2026-07-28 transport, flags (both states), ontology
pnpm start        # just the servers, on ports 4000 / 4100 / 4200
```

Run these from this folder, or from anywhere with `pnpm --filter @skunkworks/mcp-enterprise-auth <script>`.

## Feature flags

This repo is trunk-based; unfinished work ships off by default behind flags
([pattern](../../FEATURE_FLAGS.md), registry in `src/flags.ts`, shared code in [`@skunkworks/flags`](../../packages/flags/)).

| Flag | Env | Default | Turns on |
| --- | --- | --- | --- |
| `cimdClientAuth` | `FLAG_CIMD_CLIENT_AUTH` | off | The client registers with the MCP authorization server through a Client ID Metadata Document (its `client_id` is the URL of a JSON document it hosts on port 4300) and authenticates with `private_key_jwt`. No pre-shared secret at the AS. The IdP puts that URL in the ID-JAG's `client_id`, so the AS can bind the grant to the client it just authenticated. |

```
FLAG_CIMD_CLIENT_AUTH=on pnpm demo
```

## Components

| Process | Port | File | Role |
| --- | --- | --- | --- |
| Enterprise IdP | 4000 | `src/idp.ts` | OIDC SSO (auth code + PKCE). RFC 8693 Token Exchange: ID Token to ID-JAG, after evaluating admin policy. |
| MCP authorization server | 4100 | `src/auth-server.ts` | Advertises `authorization_grant_profiles_supported: [id-jag]`. RFC 7523 JWT bearer grant: validates the ID-JAG, links the account, issues an access token audience-restricted to the MCP server. |
| MCP server | 4200 | `src/mcp-server.ts` | Stateless 2026-07-28 Streamable HTTP. `server/discover`, `tools/list`, `tools/call`. RFC 9728 metadata, 401 and 403 `insufficient_scope` challenges. |
| MCP client | (library) | `src/client.ts` | SSO, discovery, token exchange, JWT bearer, scope step-up. Declares the extension in every request's `_meta`. |

## Flow

1. **SSO.** The client signs the user in to the IdP and keeps the ID Token.
2. **Challenge.** The client calls the MCP server. It gets `401` with `WWW-Authenticate: Bearer resource_metadata=…, scope=…`.
3. **Discovery.** Protected Resource Metadata names the authorization server. The AS metadata lists
   `urn:ietf:params:oauth:grant-profile:id-jag`, so the client knows it can skip interactive OAuth.
4. **Token Exchange at the IdP.** `grant_type=token-exchange`, `requested_token_type=id-jag`,
   `audience=<AS issuer>`, `resource=<MCP server>`, `subject_token=<ID Token>`. The IdP evaluates policy
   and returns an ID-JAG (`typ: oauth-id-jag+jwt`) with the scopes it allows.
5. **JWT bearer at the AS.** The client sends the ID-JAG as `assertion`. The AS checks the signature
   against the trusted IdP's JWKS, `aud`, `exp`, `typ`, `client_id` binding and `jti` replay, then links
   the account (stable `iss`+`sub`, falling back to email for accounts that existed before) and issues an
   access token with `aud` = the MCP server.
6. **Call.** The client retries with the token. A `403 insufficient_scope` restarts at step 4 with the
   union of scopes. If the IdP will not grant the scope, the client stops and says so.

## Demo scenarios

| User | IdP groups | Result |
| --- | --- | --- |
| Alice | sales | read and write. Her account predates SSO, so the AS links it by email. |
| Bob | engineering | read works. `create_quote` triggers step-up; the IdP down-scopes to read, so it is refused. |
| Carol | contractors | No rule for this server. The IdP refuses the ID-JAG; the MCP server never sees her. |
| Alice, after an admin removes her from sales | none | Her cached access token works until it expires (10 min); the next exchange is refused. |

## What 2026-07-28 changes here

- No `initialize` handshake and no `Mcp-Session-Id`. Each request carries
  `io.modelcontextprotocol/protocolVersion`, `clientInfo` and `clientCapabilities` in `_meta`, and that is
  where the client declares the extension.
- `server/discover` is the capability probe. This sketch leaves it unauthenticated so a client can see
  the extension before it has a token.
- `Mcp-Method` / `Mcp-Name` headers must match the body (`-32020`); version mismatches return `-32022`.
- Every result has `resultType`; list and discover results carry `ttlMs` / `cacheScope`.
- Client credentials are keyed by AS issuer (SEP-2352).

## Sketch shortcuts (not production)

- Everything is in memory; keys are generated at boot.
- The IdP "login page" is `login_hint=<user id>`. There is no browser.
- By default clients authenticate with shared secrets at both the IdP and the AS. Flag
  `cimdClientAuth` replaces the AS secret with a Client ID Metadata Document and `private_key_jwt`;
  the sketch accepts `http://localhost` metadata URLs, where the spec requires https.
- Only OIDC ID Tokens are accepted as the subject token (no SAML / refresh-token path).
- The ID-JAG `jti` replay cache never evicts.
- The MCP server is hand-rolled to keep the auth surface visible. Swap in an SDK once SDKs ship 2026-07-28.
- Revocation is only as fast as the AS access token lifetime. Real deployments want short tokens or
  introspection.

## Org ontology study

`pnpm study` (about 10 s) models a 216-person company as an ontology (`src/ontology/`): org tree,
job functions, data domains with stewards and classifications, MCP servers, and IT-approved clients.
The IdP derives every ID-JAG from it with six rules and logs why. The study then:

1. Pushes every person through the real IdP, AS and 8 MCP servers (read and write tool each) and
   checks live enforcement against the ontology: 3,456 of 3,456 decisions matched.
2. Compiles department group rules from the same org on day one (union per department, so nobody is
   blocked) and replays a quarter of org changes against both.

Results land in `results/ontology-study.json`; `pnpm build:study-page` builds
`docs/ontology-study.html` from them. Headline: department rules start with 77 over-grants
(mostly contractors inheriting write) and end the quarter at 119 over and 48 under. The drift comes
from a new team with no rule and one data reclassification; transfers and leavers do not cause drift
because HR sync moves group membership. The ontology also surfaced conflicts worth a human decision,
such as support agents whose job needs CRM but whose clearance is below its classification.
