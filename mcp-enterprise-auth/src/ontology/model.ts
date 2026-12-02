// A small organization ontology: the facts an IdP already knows (or could) about a company,
// arranged so access to MCP servers can be derived instead of hand-listed.
//
//   Person ─memberOf→ OrgUnit ─partOf→ OrgUnit ... (tree up to the company)
//   Person ─performs→ JobFunction ─consumes/produces→ DataDomain
//   OrgUnit ─stewards→ DataDomain ─classifiedAs→ Classification
//   McpServer ─exposes→ DataDomain          Application ─approvedFor→ DataDomain

export const CLASSIFICATIONS = ["public", "internal", "confidential", "restricted"] as const;
export type Classification = (typeof CLASSIFICATIONS)[number];
export const rank = (c: Classification) => CLASSIFICATIONS.indexOf(c);

export type Employment = "employee" | "contractor";

export interface OrgUnit {
  id: string;
  name: string;
  parent?: string;
}

export interface JobFunction {
  id: string;
  name: string;
  consumes: string[]; // domains this job needs to read
  produces: string[]; // domains this job writes
  clearance: Classification;
}

export interface DataDomain {
  id: string;
  name: string;
  classification: Classification;
  steward: string; // OrgUnit id
}

export interface McpServerDef {
  id: string;
  name: string;
  domain: string;
}

export interface Application {
  id: string;
  name: string;
  approvedFor: string[]; // domains IT approved this MCP client for
}

export interface Person {
  sub: string;
  email: string;
  name: string;
  unit: string;
  fn: string;
  employment: Employment;
  active: boolean;
}

export interface Ontology {
  units: Map<string, OrgUnit>;
  functions: Map<string, JobFunction>;
  domains: Map<string, DataDomain>;
  servers: McpServerDef[];
  apps: Map<string, Application>;
  people: Map<string, Person>;
}

export const byId = <T extends { id: string }>(xs: T[]) => new Map(xs.map((x) => [x.id, x]));

/** Unit and all its ancestors, nearest first. */
export function lineage(o: Ontology, unitId: string): OrgUnit[] {
  const out: OrgUnit[] = [];
  for (let u = o.units.get(unitId); u; u = u.parent ? o.units.get(u.parent) : undefined) out.push(u);
  return out;
}

export const scopeOf = (domain: string, action: "read" | "write") => `${domain}:${action}`;

export function cloneOntology(o: Ontology): Ontology {
  return structuredClone(o);
}

// ---------- a believable mid-size company ----------

const UNITS: OrgUnit[] = [
  { id: "acme", name: "Acme" },
  { id: "revenue", name: "Revenue", parent: "acme" },
  { id: "sales", name: "Sales", parent: "revenue" },
  { id: "sales-east", name: "Sales East", parent: "sales" },
  { id: "sales-west", name: "Sales West", parent: "sales" },
  { id: "sales-ops", name: "Sales Ops", parent: "revenue" },
  { id: "finance", name: "Finance", parent: "acme" },
  { id: "accounting", name: "Accounting", parent: "finance" },
  { id: "fpa", name: "FP&A", parent: "finance" },
  { id: "engineering", name: "Engineering", parent: "acme" },
  { id: "platform", name: "Platform", parent: "engineering" },
  { id: "product-eng", name: "Product Eng", parent: "engineering" },
  { id: "support", name: "Support", parent: "acme" },
  { id: "people", name: "People (HR)", parent: "acme" },
  { id: "legal", name: "Legal", parent: "acme" },
];

const FUNCTIONS: JobFunction[] = [
  { id: "account-exec", name: "Account executive", consumes: ["quotes", "crm", "pricing", "wiki"], produces: ["quotes", "crm", "wiki"], clearance: "confidential" },
  { id: "sales-manager", name: "Sales manager", consumes: ["quotes", "crm", "pricing", "wiki"], produces: ["quotes", "crm", "pricing", "wiki"], clearance: "confidential" },
  { id: "sales-ops-analyst", name: "Sales ops analyst", consumes: ["quotes", "crm", "pricing", "billing", "wiki"], produces: ["crm", "wiki"], clearance: "confidential" },
  { id: "accountant", name: "Accountant", consumes: ["billing", "quotes", "pricing", "wiki"], produces: ["billing", "wiki"], clearance: "restricted" },
  { id: "fpa-analyst", name: "FP&A analyst", consumes: ["billing", "pricing", "quotes", "wiki"], produces: ["pricing", "wiki"], clearance: "restricted" },
  { id: "engineer", name: "Software engineer", consumes: ["code", "tickets", "wiki"], produces: ["code", "wiki"], clearance: "internal" },
  { id: "eng-manager", name: "Engineering manager", consumes: ["code", "tickets", "wiki"], produces: ["code", "wiki"], clearance: "confidential" },
  { id: "support-agent", name: "Support agent", consumes: ["tickets", "crm", "wiki"], produces: ["tickets", "wiki"], clearance: "internal" },
  { id: "hr-partner", name: "HR partner", consumes: ["hr", "wiki"], produces: ["hr", "wiki"], clearance: "restricted" },
  { id: "counsel", name: "Counsel", consumes: ["quotes", "billing", "hr", "wiki"], produces: ["wiki"], clearance: "restricted" },
];

const DOMAINS: DataDomain[] = [
  { id: "quotes", name: "Quotes", classification: "confidential", steward: "sales" },
  { id: "crm", name: "CRM", classification: "confidential", steward: "revenue" },
  { id: "pricing", name: "Pricing", classification: "confidential", steward: "finance" },
  { id: "billing", name: "Billing", classification: "restricted", steward: "accounting" },
  { id: "code", name: "Source code", classification: "internal", steward: "engineering" },
  { id: "tickets", name: "Support tickets", classification: "internal", steward: "support" },
  { id: "hr", name: "HR records", classification: "restricted", steward: "people" },
  { id: "wiki", name: "Company wiki", classification: "internal", steward: "acme" },
];

const SERVERS: McpServerDef[] = DOMAINS.map((d) => ({ id: d.id, name: `${d.name} MCP`, domain: d.id }));

const APPS: Application[] = [
  // IT approved the agent for everything except HR records.
  { id: "quotegoat-agent", name: "QuoteGoat agent", approvedFor: DOMAINS.map((d) => d.id).filter((d) => d !== "hr") },
];

/** Headcount plan: [unit, function, employees, contractors]. */
const STAFFING: [string, string, number, number][] = [
  ["sales-east", "account-exec", 28, 0],
  ["sales-east", "sales-manager", 3, 0],
  ["sales-west", "account-exec", 24, 0],
  ["sales-west", "sales-manager", 3, 0],
  ["sales-ops", "sales-ops-analyst", 9, 2],
  ["accounting", "accountant", 11, 2],
  ["fpa", "fpa-analyst", 7, 0],
  ["platform", "engineer", 26, 8],
  ["platform", "eng-manager", 3, 0],
  ["product-eng", "engineer", 34, 10],
  ["product-eng", "eng-manager", 4, 0],
  ["support", "support-agent", 22, 9],
  ["people", "hr-partner", 6, 0],
  ["legal", "counsel", 4, 1],
];

const FIRST = ["Ana", "Ben", "Chen", "Dara", "Eli", "Fay", "Gus", "Hana", "Ivo", "Jo", "Kai", "Lena", "Mo", "Nia", "Oren", "Pia", "Raj", "Sol", "Tess", "Uma", "Vic", "Wren", "Yara", "Zed"];

export function buildOntology(): Ontology {
  const people = new Map<string, Person>();
  let n = 0;
  for (const [unit, fn, emp, con] of STAFFING) {
    for (let i = 0; i < emp + con; i++) {
      n++;
      const sub = `00u_${String(n).padStart(4, "0")}`;
      const first = FIRST[n % FIRST.length]!;
      people.set(sub, {
        sub,
        email: `${first.toLowerCase()}.${n}@acme.example`,
        name: `${first} ${n}`,
        unit,
        fn,
        employment: i < emp ? "employee" : "contractor",
        active: true,
      });
    }
  }
  return { units: byId(UNITS), functions: byId(FUNCTIONS), domains: byId(DOMAINS), servers: SERVERS, apps: byId(APPS), people };
}
