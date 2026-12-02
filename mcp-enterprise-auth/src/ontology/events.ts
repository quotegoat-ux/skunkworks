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

export const QUARTER: OrgEvent[] = [
  {
    id: "transfer-support-eng",
    label: "6 support agents move to Product Eng as engineers",
    factEdits: 12,
    apply: (o) => pick(o, (p) => p.fn === "support-agent" && p.employment === "employee", 6).map((p) => ((p.unit = "product-eng"), (p.fn = "engineer"), p.sub)),
  },
  {
    id: "transfer-ae-ops",
    label: "3 account execs move to Sales Ops",
    factEdits: 6,
    apply: (o) => pick(o, (p) => p.fn === "account-exec" && p.unit === "sales-east", 3).map((p) => ((p.unit = "sales-ops"), (p.fn = "sales-ops-analyst"), p.sub)),
  },
  {
    id: "promote",
    label: "4 account execs promoted to sales manager",
    factEdits: 4,
    apply: (o) => pick(o, (p) => p.fn === "account-exec" && p.unit === "sales-east", 4, 3).map((p) => ((p.fn = "sales-manager"), p.sub)),
  },
  {
    id: "convert",
    label: "5 platform contractors converted to employees",
    factEdits: 5,
    apply: (o) => pick(o, (p) => p.employment === "contractor" && p.unit === "platform", 5).map((p) => ((p.employment = "employee"), p.sub)),
  },
  {
    id: "offboard",
    label: "10 people leave",
    factEdits: 10,
    apply: (o) => [...o.people.values()].filter((_, i) => i % 23 === 7).slice(0, 10).map((p) => ((p.active = false), p.sub)),
  },
  {
    id: "new-team",
    label: "New Sales Central team; 8 West account execs move in",
    factEdits: 9,
    apply: (o) => {
      o.units.set("sales-central", { id: "sales-central", name: "Sales Central", parent: "sales" });
      return pick(o, (p) => p.fn === "account-exec" && p.unit === "sales-west", 8).map((p) => ((p.unit = "sales-central"), p.sub));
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
