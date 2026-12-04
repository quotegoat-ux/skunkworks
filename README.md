# skunkworks

Prototypes, in one pnpm workspace. Trunk-based development on `main`, with unfinished work behind
feature flags ([FEATURE_FLAGS.md](FEATURE_FLAGS.md)). Working rules for people and agents:
[AGENTS.md](AGENTS.md).

```
pnpm install
pnpm check                       # lint, typecheck, all tests
pnpm new my-idea "What it explores"
```

| Prototype | What |
| --- | --- |
| [mcp-enterprise-auth](prototypes/mcp-enterprise-auth/) | MCP 2026-07-28 server with Enterprise-Managed Authorization (ID-JAG), plus an org-ontology access study |

| Package | What |
| --- | --- |
| [@skunkworks/flags](packages/flags/) | Typed, env-driven feature flags and their guard tests |
| [@skunkworks/tsconfig](packages/tsconfig/) | Shared TypeScript settings |

Requires Node 22+ and pnpm 10 (`corepack enable` picks up the pinned version).
