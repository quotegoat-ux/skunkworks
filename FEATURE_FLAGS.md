# Feature flags

skunkworks uses trunk-based development. Everyone commits to `main`; there are no pull requests.
Unfinished or experimental behavior ships to `main` **behind a flag that is off by default**, so
`main` always builds, its tests pass, and the default behavior is the last thing that was finished.

The shared code is [`@skunkworks/flags`](packages/flags/): `defineFlags()` builds the typed helpers
from a registry, and `flagGuardTests()` from `@skunkworks/flags/testing` registers the guard tests.
Each prototype owns its registry in `src/flags.ts` and calls the guards from `src/flags.test.ts`.
`pnpm new` scaffolds both with an empty registry; `prototypes/mcp-enterprise-auth/src/flags.ts` is a
worked example with one flag.

## The pattern

**1. Declare once.** A flag exists only as an entry in the prototype's `FLAGS` registry:

```ts
import { defineFlags, type FlagRegistry, type FlagsOf } from "@skunkworks/flags";

export const FLAGS = {
  cimdClientAuth: {
    env: "FLAG_CIMD_CLIENT_AUTH",       // FLAG_ + UPPER_SNAKE of the key
    description: "What turns on, in one sentence.",
    owner: "southouterspace",           // GitHub login of whoever removes it
    added: "2026-12-04",
    removeBy: "2027-02-01",             // at most ~8 weeks out
    default: false,                     // new work is always off by default
  },
} as const satisfies FlagRegistry;

export type Flags = FlagsOf<typeof FLAGS>;
export const { DEFAULT_FLAGS, withFlags, loadFlags, describeFlags } = defineFlags(FLAGS);
```

Everything else imports from `./flags.ts`, never from `@skunkworks/flags` directly.

Keys are camelCase and say what the flag turns on (`cimdClientAuth`), never `newX`, `useV2` or
`enableStuff`. One flag per independently shippable change.

**2. Read once, at the entrypoint.** `loadFlags()` reads the environment, once, in each entrypoint
(`start.ts`, `demo.ts`, a script). It returns a frozen, typed `Flags` object.

**3. Pass it down.** Components take `flags: Flags` as a parameter (usually via an options object)
and default to `DEFAULT_FLAGS`. No module reads `process.env.FLAG_*` itself; a test enforces this.
This keeps every flag decision visible in a signature and lets tests set flags without touching the
environment.

**4. Branch at the boundary, not everywhere.** Resolve a flag as high as possible into a value
(a strategy, a credential, an options field) and let the rest of the code use that value. For
example `cimdClientAuth` picks which client credential the stack builds; the client then follows the
credential's `kind` and never checks the flag again. Mark the code a flag owns with a
`// flag <name>` comment so it is easy to find and delete.

**5. Test both states.** Every flag needs tests with it off (behavior unchanged) and on (the new
behavior works). Use `withFlags({ name: true })`; never mutate `process.env` in tests.

**6. Fail loudly.** `loadFlags()` throws on a value it does not understand and on any `FLAG_*`
variable that is not declared, so a typo cannot silently fall back to the default.

## Turning flags on

```
FLAG_CIMD_CLIENT_AUTH=on pnpm --filter @skunkworks/mcp-enterprise-auth demo
```

Accepted values: `on`/`off`, `true`/`false`, `1`/`0`. Entrypoints print the active flags at startup.

## Lifecycle

1. **Add** the flag, default `false`, with a `removeBy` date. Commit to `main` with the flag off.
2. **Build** on `main` in small commits. Both states stay green.
3. **Decide.** Flip `default` to `true` when the new path is the one we want, or delete the new code
   if it is not.
4. **Remove** before `removeBy`: delete the losing path, the `// flag` branches and the declaration
   in one commit. The guard tests fail once `removeBy` passes, so a forgotten flag breaks the build
   instead of rotting.

## Commits on trunk

- Commit straight to `main`, small and often. Pull with rebase before pushing.
- Before each push: `pnpm check` passes at the repo root, with all flags at their defaults.
- Commit messages say which flag a change is behind, e.g. `cimd: verify client assertions (flag cimdClientAuth)`.
