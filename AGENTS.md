# skunkworks

Prototypes, one folder per project. Each folder is its own npm package with its own README.

- Trunk-based: commit and push straight to `main`. No pull requests, no long-lived branches.
- New or unfinished behavior goes behind a feature flag that is off by default. Follow
  [FEATURE_FLAGS.md](FEATURE_FLAGS.md) exactly: declare in `src/flags.ts`, read with `loadFlags()` at
  entrypoints only, pass `Flags` down, test both states, remove before `removeBy`.
- Before pushing: `npm run typecheck && npm test` in the project you changed.
- The repo is public. Never commit real secrets; demo secrets must be obviously fake.
