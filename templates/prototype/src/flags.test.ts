// Guards for the flag pattern. See /FEATURE_FLAGS.md.
import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { flagGuardTests } from "@skunkworks/flags/testing";
import { DEFAULT_FLAGS, FLAGS, loadFlags } from "./flags.ts";

flagGuardTests(FLAGS, { srcDir: fileURLToPath(new URL(".", import.meta.url)) });

test("loadFlags with no overrides returns the defaults", () => {
  assert.deepEqual(loadFlags({}), DEFAULT_FLAGS);
});
