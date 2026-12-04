// Guards for the flag pattern. See /FEATURE_FLAGS.md.
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { flagGuardTests } from "@skunkworks/flags/testing";
import { DEFAULT_FLAGS, FLAGS, loadFlags } from "./flags.ts";

flagGuardTests(FLAGS, { srcDir: fileURLToPath(new URL(".", import.meta.url)) });

test("loadFlags parses this prototype's flags", () => {
  assert.deepEqual(loadFlags({}), DEFAULT_FLAGS);
  assert.equal(loadFlags({ FLAG_CIMD_CLIENT_AUTH: "on" }).cimdClientAuth, true);
  assert.equal(loadFlags({ FLAG_CIMD_CLIENT_AUTH: "0" }).cimdClientAuth, false);
  assert.throws(() => loadFlags({ FLAG_CIMD_CLIENT_AUTH_TYPO: "on" }), /Undeclared/);
});
