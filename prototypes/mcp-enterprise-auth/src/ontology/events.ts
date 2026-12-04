// A quarter of ordinary org churn, applied to the ontology as plain fact edits.

import type { Ontology, Person } from "./model.ts";

export interface OrgEvent {
  id: string;
  label: string;
  /** Number of ontology facts the event edits. */
  factEdits: number;
  apply(o: Ontology): string[]; // returns subs touched
}

const pick = (o: Ontology, f: (p: Person) => boolean, n: number, skip = 0) =>
  [...o.people.values()].filter((p) => p.active && f(p)).slice(skip, skip + n);

/** Applies the same fact edits to each person and returns their subs. */
const edit = (people: Person[], patch: Partial<Person>) =>
  people.map((p) => {
    Object.assign(p, patch);
    return p.sub;
  });

export const QUARTER: OrgEvent[] = [
  {
    id: "transfer-support-eng",
    label: "6 support agents move to Product Eng as engineers",
    factEdits: 12,
    apply: (o) => edit(pick(o, (p) => p.fn === "support-agent" && p.employment === "employee", 6), { unit: "product-eng", fn: "engineer" }),
  },
  {
    id: "transfer-ae-ops",
    label: "3 account execs move to Sales Ops",
    factEdits: 6,
    apply: (o) => edit(pick(o, (p) => p.fn === "account-exec" && p.unit === "sales-east", 3), { unit: "sales-ops", fn: "sales-ops-analyst" }),
  },
  {
    id: "promote",
    label: "4 account execs promoted to sales manager",
    factEdits: 4,
    apply: (o) => edit(pick(o, (p) => p.fn === "account-exec" && p.unit === "sales-east", 4, 3), { fn: "sales-manager" }),
  },
  {
    id: "convert",
    label: "5 platform contractors converted to employees",
    factEdits: 5,
    apply: (o) => edit(pick(o, (p) => p.employment === "contractor" && p.unit === "platform", 5), { employment: "employee" }),
  },
  {
    id: "offboard",
    label: "10 people leave",
    factEdits: 10,
    apply: (o) => edit([...o.people.values()].filter((_, i) => i % 23 === 7).slice(0, 10), { active: false }),
  },
  {
    id: "new-team",
    label: "New Sales Central team; 8 West account execs move in",
    factEdits: 9,
    apply: (o) => {
      o.units.set("sales-central", { id: "sales-central", name: "Sales Central", parent: "sales" });
      return edit(pick(o, (p) => p.fn === "account-exec" && p.unit === "sales-west", 8), { unit: "sales-central" });
    },
  },
  {
    id: "reclassify",
    label: "Pricing reclassified confidential to restricted",
    factEdits: 1,
    apply: (o) => {
      o.domains.get("pricing")!.classification = "restricted";
      return [...o.people.values()].filter((p) => o.functions.get(p.fn)!.consumes.includes("pricing")).map((p) => p.sub);
    },
  },
];
