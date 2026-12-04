import assert from "node:assert/strict";
import { test } from "node:test";
import { buildOntology, type Person } from "./model.ts";
import { decide } from "./reasoner.ts";
import { compileGroupRules, groupGrants } from "./baseline.ts";

const APP = "quotegoat-agent";
const find = (o: ReturnType<typeof buildOntology>, f: (p: Person) => boolean) => [...o.people.values()].find(f)!;

test("stewardship flows down the org tree: a brand-new sales team can write quotes", () => {
  const o = buildOntology();
  o.units.set("sales-central", { id: "sales-central", name: "Sales Central", parent: "sales" });
  const ae = find(o, (p) => p.fn === "account-exec");
  ae.unit = "sales-central";
  assert.equal(decide(o, ae, APP, "quotes", "write").granted, true);
});

test("department rules built on day one do not know about the new team", () => {
  const o = buildOntology();
  const rules = compileGroupRules(o, APP);
  o.units.set("sales-central", { id: "sales-central", name: "Sales Central", parent: "sales" });
  const ae = find(o, (p) => p.fn === "account-exec");
  ae.unit = "sales-central";
  assert.equal(groupGrants(rules, o, ae.sub).size, 0);
});

test("contractors inherit read but never write, even where their department writes", () => {
  const o = buildOntology();
  const c = find(o, (p) => p.unit === "platform" && p.employment === "contractor");
  assert.equal(decide(o, c, APP, "code", "read").granted, true);
  assert.deepEqual(decide(o, c, APP, "code", "write").why, ["contractors never write"]);
});

test("one classification change is enough to withdraw access", () => {
  const o = buildOntology();
  const ae = find(o, (p) => p.fn === "account-exec");
  assert.equal(decide(o, ae, APP, "pricing", "read").granted, true);
  o.domains.get("pricing")!.classification = "restricted";
  assert.equal(decide(o, ae, APP, "pricing", "read").granted, false);
});
