// Guards for the flag pattern itself. See /FEATURE_FLAGS.md.
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { DEFAULT_FLAGS, FLAGS, loadFlags } from "./flags.ts";

const today = new Date().toISOString().slice(0, 10);

test("no flag is past its removeBy date", () => {
  const overdue = Object.entries(FLAGS).filter(([, d]) => d.removeBy < today);
  assert.deepEqual(
    overdue.map(([k, d]) => `${k} (removeBy ${d.removeBy}, owner ${d.owner})`),
    [],
    "Remove these flags: keep the winning path, delete the other, delete the declaration.",
  );
});

test("declarations are well formed", () => {
  const envs = Object.values(FLAGS).map((d) => d.env);
  assert.equal(new Set(envs).size, envs.length, "env names must be unique");
  for (const [k, d] of Object.entries(FLAGS)) {
    assert.match(d.env, /^FLAG_[A-Z0-9_]+$/, k);
    assert.ok(d.added <= d.removeBy, `${k}: removeBy before added`);
    assert.ok(d.owner && d.description, `${k}: owner and description are required`);
  }
});

test("only src/flags.ts reads FLAG_ variables from the environment", () => {
  const offenders: string[] = [];
  const walk = (dir: string) => {
    for (const f of readdirSync(dir)) {
      const p = join(dir, f);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.ts$/.test(f) && !/flags(\.test)?\.ts$/.test(f) && /process\.env(\.|\[["'`])FLAG_/.test(readFileSync(p, "utf8"))) offenders.push(p);
    }
  };
  walk(new URL(".", import.meta.url).pathname);
  assert.deepEqual(offenders, [], "Read flags with loadFlags() at the entrypoint and pass them down.");
});

test("loadFlags parses values and rejects typos", () => {
  assert.deepEqual(loadFlags({}), DEFAULT_FLAGS);
  assert.equal(loadFlags({ FLAG_CIMD_CLIENT_AUTH: "on" }).cimdClientAuth, true);
  assert.equal(loadFlags({ FLAG_CIMD_CLIENT_AUTH: "0" }).cimdClientAuth, false);
  assert.throws(() => loadFlags({ FLAG_CIMD_CLIENT_AUTH: "yes please" }), /not a flag value/);
  assert.throws(() => loadFlags({ FLAG_CIMD_CLIENT_AUTH_TYPO: "on" }), /Undeclared/);
});
