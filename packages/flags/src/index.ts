// Feature flags. The pattern is documented in /FEATURE_FLAGS.md at the repo root.
//
// Each prototype declares its own registry in src/flags.ts and passes it to defineFlags().
// Rules this package enforces:
//   - A flag exists only if it is declared in the registry.
//   - Flags are read from the environment once, at an entrypoint, by loadFlags().
//     Everything else receives a `Flags` value as an argument. No process.env reads elsewhere.
//   - Bad values and undeclared FLAG_* variables fail at startup instead of silently defaulting.
//   - Every flag has a removeBy date; the guard tests in ./testing fail once it passes.

type IsoDate = `${number}-${number}-${number}`;

export interface FlagDef {
  /** Environment variable that overrides the default. Must start with FLAG_. */
  env: `FLAG_${string}`;
  description: string;
  /** GitHub login of whoever removes it. */
  owner: string;
  added: IsoDate;
  /** After this date the flag must be gone: default kept, other path deleted. */
  removeBy: IsoDate;
  default: boolean;
}

export type FlagRegistry = Readonly<Record<string, FlagDef>>;
export type FlagsOf<R extends FlagRegistry> = Readonly<Record<keyof R & string, boolean>>;

const ON = new Set(["1", "true", "on"]);
const OFF = new Set(["0", "false", "off"]);

export function defineFlags<R extends FlagRegistry>(registry: R) {
  type Name = keyof R & string;
  type Flags = FlagsOf<R>;
  const entries = Object.entries(registry) as [Name, FlagDef][];

  /** Every flag at its default. Tests and libraries start here and override explicitly. */
  const DEFAULT_FLAGS: Flags = Object.freeze(Object.fromEntries(entries.map(([k, d]) => [k, d.default])) as Record<Name, boolean>);

  function withFlags(overrides: Partial<Record<Name, boolean>>): Flags {
    return Object.freeze({ ...DEFAULT_FLAGS, ...overrides });
  }

  /** Call once per process, at the entrypoint. */
  function loadFlags(env: Record<string, string | undefined> = process.env): Flags {
    const known = new Map<string, Name>(entries.map(([k, d]) => [d.env, k]));
    const unknown = Object.keys(env).filter((k) => k.startsWith("FLAG_") && !known.has(k));
    if (unknown.length) throw new Error(`Undeclared feature flag(s): ${unknown.join(", ")}. Declare them in src/flags.ts.`);

    const out: Partial<Record<Name, boolean>> = {};
    for (const [envName, name] of known) {
      const raw = env[envName]?.trim().toLowerCase();
      if (raw === undefined || raw === "") continue;
      if (ON.has(raw)) out[name] = true;
      else if (OFF.has(raw)) out[name] = false;
      else throw new Error(`${envName}=${env[envName]} is not a flag value; use on/off, true/false or 1/0.`);
    }
    return withFlags(out);
  }

  function describeFlags(flags: Flags): string {
    if (entries.length === 0) return "(none declared)";
    return entries.map(([k, d]) => `${k}=${flags[k] ? "on" : "off"}${flags[k] !== d.default ? " (override)" : ""}`).join(", ");
  }

  return { FLAGS: registry, DEFAULT_FLAGS, withFlags, loadFlags, describeFlags };
}
