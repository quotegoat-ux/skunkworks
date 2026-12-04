// Guard tests for the flag pattern. Each prototype's src/flags.test.ts calls flagGuardTests().
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { FlagRegistry } from "./index.ts";

export interface GuardOptions {
  /** The prototype's src directory, scanned for stray process.env.FLAG_* reads. */
  srcDir: string;
  /** Defaults to the current date. Tests of this package pin it. */
  today?: string;
}

export function flagGuardTests(registry: FlagRegistry, { srcDir, today = new Date().toISOString().slice(0, 10) }: GuardOptions): void {
  test("no flag is past its removeBy date", () => {
    assert.deepEqual(
      Object.entries(registry)
        .filter(([, d]) => d.removeBy < today)
        .map(([k, d]) => `${k} (removeBy ${d.removeBy}, owner ${d.owner})`),
      [],
      "Remove these flags: keep the winning path, delete the other, delete the declaration.",
    );
  });

  test("declarations are well formed", () => {
    const envs = Object.values(registry).map((d) => d.env);
    assert.equal(new Set(envs).size, envs.length, "env names must be unique");
    for (const [k, d] of Object.entries(registry)) {
      assert.match(d.env, /^FLAG_[A-Z0-9_]+$/, k);
      assert.ok(d.added <= d.removeBy, `${k}: removeBy before added`);
      assert.ok(d.owner && d.description, `${k}: owner and description are required`);
    }
  });

  test("only src/flags.ts reads FLAG_ variables from the environment", () => {
    assert.deepEqual(strayEnvReads(srcDir), [], "Read flags with loadFlags() at the entrypoint and pass them down.");
  });
}

export function strayEnvReads(dir: string): string[] {
  const offenders: string[] = [];
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) offenders.push(...strayEnvReads(p));
    else if (/\.ts$/.test(f) && !/flags(\.test)?\.ts$/.test(f) && /process\.env(\.|\[["'`])FLAG_/.test(readFileSync(p, "utf8"))) offenders.push(p);
  }
  return offenders;
}
