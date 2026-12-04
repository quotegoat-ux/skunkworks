# skunkworks

Prototypes in one pnpm workspace. TypeScript, run directly with `tsx` (no build step), tested with
`node:test`, linted with Biome.

## Layout

```
prototypes/<name>/   one folder per prototype; each is a workspace package named @skunkworks/<name>
packages/flags/      @skunkworks/flags: feature flag parsing and guard tests (see FEATURE_FLAGS.md)
packages/tsconfig/   @skunkworks/tsconfig: shared compiler settings; every tsconfig extends base.json
templates/prototype/ what `pnpm new` copies; not a workspace package
scripts/             repo tooling
```

Code shared by two or more prototypes goes in `packages/<name>` as `@skunkworks/<name>`, exported as
TypeScript source (`"exports": { ".": "./src/index.ts" }`) and depended on with `"workspace:*"`.
A prototype never imports from another prototype.

## Commands

Run from the repo root:

- `pnpm install` once after cloning or after any package.json change. Use pnpm, not npm or yarn.
- `pnpm check` runs lint, typecheck and every package's tests. CI runs the same on each push to `main`.
- `pnpm --filter @skunkworks/<name> <script>` runs one package's script. Inside a package folder,
  `pnpm <script>` works too.
- `pnpm new <name> "one-line description"` scaffolds `prototypes/<name>` with flags and tests wired up.
  Then run `pnpm install` and add the prototype to the table in README.md.
- Shared dev tools (`typescript`, `tsx`, `@types/node`, `@biomejs/biome`) are root devDependencies.
  Packages add only what they use at runtime or uniquely need.

## Rules

- Trunk-based: commit and push straight to `main`. No pull requests, no long-lived branches.
  Pull with rebase before pushing.
- New or unfinished behavior goes behind a feature flag that is off by default. Follow
  [FEATURE_FLAGS.md](FEATURE_FLAGS.md) exactly: declare in the prototype's `src/flags.ts`, read with
  `loadFlags()` at entrypoints only, pass `Flags` down, test both states, remove before `removeBy`.
- Before pushing: `pnpm check` passes with all flags at their defaults.
- The repo is public. Never commit real secrets; demo secrets must be obviously fake.
