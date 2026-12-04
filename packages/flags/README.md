# @skunkworks/flags

Typed, env-driven feature flags. The pattern and its rules are in [FEATURE_FLAGS.md](../../FEATURE_FLAGS.md).

- `defineFlags(registry)` returns `DEFAULT_FLAGS`, `withFlags`, `loadFlags` and `describeFlags`, typed to the registry.
- `flagGuardTests(registry, { srcDir })` from `@skunkworks/flags/testing` registers the guard tests:
  no flag past `removeBy`, well-formed declarations, no `process.env.FLAG_*` reads outside `flags.ts`.
