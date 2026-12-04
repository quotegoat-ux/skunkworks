// Feature flags. The pattern is documented in /FEATURE_FLAGS.md at the repo root.
//
// Rules this file enforces:
//   - A flag exists only if it is declared in FLAGS below.
//   - Flags are read from the environment once, at an entrypoint, by loadFlags().
//     Everything else receives a `Flags` value as an argument. No process.env reads elsewhere.
//   - Bad values and undeclared FLAG_* variables fail at startup instead of silently defaulting.
//   - Every flag has a removeBy date; flags.test.ts fails once it passes.

export interface FlagDef {
  /** Environment variable that overrides the default. Must start with FLAG_. */
  env: `FLAG_${string}`;
  description: string;
  /** GitHub login of whoever removes it. */
  owner: string;
  added: `${number}-${number}-${number}`;
  /** After this date the flag must be gone: default kept, other path deleted. */
  removeBy: `${number}-${number}-${number}`;
  default: boolean;
}

export const FLAGS = {
  cimdClientAuth: {
    env: "FLAG_CIMD_CLIENT_AUTH",
    description:
      "MCP client registers with the MCP authorization server through a Client ID Metadata Document and authenticates with private_key_jwt, instead of a pre-shared client secret.",
    owner: "southouterspace",
    added: "2026-12-04",
    removeBy: "2027-02-01",
    default: false,
  },
} as const satisfies Record<string, FlagDef>;

export type FlagName = keyof typeof FLAGS;
export type Flags = Readonly<Record<FlagName, boolean>>;

const ON = new Set(["1", "true", "on"]);
const OFF = new Set(["0", "false", "off"]);

/** Every flag at its default. Tests and libraries start here and override explicitly. */
export const DEFAULT_FLAGS: Flags = Object.freeze(
  Object.fromEntries(Object.entries(FLAGS).map(([k, d]) => [k, d.default])) as Record<FlagName, boolean>,
);

export function withFlags(overrides: Partial<Record<FlagName, boolean>>): Flags {
  return Object.freeze({ ...DEFAULT_FLAGS, ...overrides });
}

/** Call once per process, at the entrypoint. */
export function loadFlags(env: Record<string, string | undefined> = process.env): Flags {
  const known = new Map<string, FlagName>(Object.entries(FLAGS).map(([k, d]) => [d.env, k as FlagName]));
  const unknown = Object.keys(env).filter((k) => k.startsWith("FLAG_") && !known.has(k));
  if (unknown.length) throw new Error(`Undeclared feature flag(s): ${unknown.join(", ")}. Declare them in src/flags.ts.`);

  const out: Partial<Record<FlagName, boolean>> = {};
  for (const [envName, name] of known) {
    const raw = env[envName]?.trim().toLowerCase();
    if (raw === undefined || raw === "") continue;
    if (ON.has(raw)) out[name] = true;
    else if (OFF.has(raw)) out[name] = false;
    else throw new Error(`${envName}=${env[envName]} is not a flag value; use on/off, true/false or 1/0.`);
  }
  return withFlags(out);
}

export function describeFlags(flags: Flags): string {
  return Object.entries(flags)
    .map(([k, v]) => `${k}=${v ? "on" : "off"}${v !== FLAGS[k as FlagName].default ? " (override)" : ""}`)
    .join(", ");
}
