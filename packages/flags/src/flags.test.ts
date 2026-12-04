import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { defineFlags, type FlagRegistry } from "./index.ts";
import { strayEnvReads } from "./testing.ts";

const registry = {
  fastPath: {
    env: "FLAG_FAST_PATH",
    description: "Test flag.",
    owner: "test",
    added: "2026-01-01",
    removeBy: "2026-02-01",
    default: false,
  },
  keptOn: {
    env: "FLAG_KEPT_ON",
    description: "Test flag that defaults on.",
    owner: "test",
    added: "2026-01-01",
    removeBy: "2026-02-01",
    default: true,
  },
} as const satisfies FlagRegistry;

const { DEFAULT_FLAGS, loadFlags, withFlags, describeFlags } = defineFlags(registry);

test("defaults come from the registry and are frozen", () => {
  assert.deepEqual(DEFAULT_FLAGS, { fastPath: false, keptOn: true });
  assert.ok(Object.isFrozen(DEFAULT_FLAGS));
  assert.ok(Object.isFrozen(withFlags({ fastPath: true })));
});

test("loadFlags parses values and rejects typos", () => {
  assert.deepEqual(loadFlags({}), DEFAULT_FLAGS);
  assert.deepEqual(loadFlags({ FLAG_FAST_PATH: " ON ", FLAG_KEPT_ON: "0" }), { fastPath: true, keptOn: false });
  assert.deepEqual(loadFlags({ FLAG_FAST_PATH: "" }), DEFAULT_FLAGS);
  assert.throws(() => loadFlags({ FLAG_FAST_PATH: "yes please" }), /not a flag value/);
  assert.throws(() => loadFlags({ FLAG_FAST_PAHT: "on" }), /Undeclared/);
});

test("describeFlags marks overrides", () => {
  assert.equal(describeFlags(withFlags({ fastPath: true })), "fastPath=on (override), keptOn=on");
  assert.equal(defineFlags({}).describeFlags(defineFlags({}).DEFAULT_FLAGS), "(none declared)");
});

test("strayEnvReads finds FLAG_ reads outside flags.ts", () => {
  const dir = mkdtempSync(join(tmpdir(), "flags-"));
  mkdirSync(join(dir, "nested"));
  writeFileSync(join(dir, "flags.ts"), "process.env.FLAG_OK");
  writeFileSync(join(dir, "clean.ts"), "process.env.HOME");
  writeFileSync(join(dir, "nested", "bad.ts"), 'process.env["FLAG_SNEAKY"]');
  assert.deepEqual(strayEnvReads(dir), [join(dir, "nested", "bad.ts")]);
});
