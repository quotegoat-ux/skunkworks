// Feature flags for this prototype. The pattern is documented in /FEATURE_FLAGS.md at the repo root;
// parsing and guard tests live in @skunkworks/flags. Declare flags here and nowhere else.
import { defineFlags, type FlagRegistry, type FlagsOf } from "@skunkworks/flags";

export const FLAGS = {} as const satisfies FlagRegistry;

export type FlagName = keyof typeof FLAGS;
export type Flags = FlagsOf<typeof FLAGS>;

export const { DEFAULT_FLAGS, withFlags, loadFlags, describeFlags } = defineFlags(FLAGS);
