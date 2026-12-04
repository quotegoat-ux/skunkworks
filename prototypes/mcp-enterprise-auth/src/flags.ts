// Feature flags for this prototype. The pattern is documented in /FEATURE_FLAGS.md at the repo root;
// parsing and guard tests live in @skunkworks/flags. Declare flags here and nowhere else.
import { defineFlags, type FlagRegistry, type FlagsOf } from "@skunkworks/flags";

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
} as const satisfies FlagRegistry;

export type FlagName = keyof typeof FLAGS;
export type Flags = FlagsOf<typeof FLAGS>;

export const { DEFAULT_FLAGS, withFlags, loadFlags, describeFlags } = defineFlags(FLAGS);
