// Empirical study: derive MCP access from an org ontology, run every employee through the real
// IdP -> AS -> MCP flow, and compare against department group rules before and after a quarter
// of org changes.   `npm run study`  (writes results/ontology-study.json)

import { mkdirSync, writeFileSync } from "node:fs";
import { EnterpriseAuthError, EnterpriseMcpClient } from "../client.ts";
import { loadFlags } from "../flags.ts";
import { startStack } from "../stack.ts";
import { compileGroupRules, groupGrants, groupPolicy, ruleCount, type GroupRules } from "./baseline.ts";
import { QUARTER } from "./events.ts";
import { buildOntology, cloneOntology, scopeOf, type Ontology, type Person } from "./model.ts";
import { decide, entitlements, ontologyDirectory, ontologyResources, type Action } from "./reasoner.ts";

const APP = "quotegoat-agent";
type Outcome = "allowed" | "idp_denied" | "scope_denied" | "login_denied" | "error";
interface Row { sub: string; unit: string; fn: string; employment: string; server: string; read: Outcome; write: Outcome; firstMs: number; warmMs: number }

const ref = { o: buildOntology() };
const t0 = cloneOntology(ref.o);
const stack = await startStack(7100, { flags: loadFlags(), resources: ontologyResources(ref.o), directory: (urls) => ontologyDirectory(urls, ref) });
const mcpUrl = (server: string) => `${stack.urls.mcpOrigin}/mcp/${server}`;

function classify(e: unknown): Outcome {
  if (!(e instanceof EnterpriseAuthError)) return "error";
  if (/IdP refused/.test(e.message)) return "idp_denied";
  if (/policy granted only|insufficient_scope/.test(e.message)) return "scope_denied";
  if (/SSO/.test(e.message)) return "login_denied";
  return "error";
}

async function timed(f: () => Promise<unknown>): Promise<[Outcome, number]> {
  const t = performance.now();
  try {
    await f();
    return ["allowed", performance.now() - t];
  } catch (e) {
    return [classify(e), performance.now() - t];
  }
}

/** Every person x every MCP server x {read tool, write tool}, through real HTTP. */
async function sweep(o: Ontology): Promise<Row[]> {
  const rows: Row[] = [];
  const people = [...o.people.values()];
  const worker = async (p: Person) => {
    const c = new EnterpriseMcpClient(stack.orgConfig);
    let loggedIn = true;
    try { await c.login(p.sub); } catch { loggedIn = false; }
    for (const s of o.servers) {
      const base = { sub: p.sub, unit: p.unit, fn: p.fn, employment: p.employment, server: s.id };
      if (!loggedIn) { rows.push({ ...base, read: "login_denied", write: "login_denied", firstMs: 0, warmMs: 0 }); continue; }
      const [read, firstMs] = await timed(() => c.callTool(mcpUrl(s.id), `search_${s.id}`, {}));
      const [, warmMs] = read === "allowed" ? await timed(() => c.callTool(mcpUrl(s.id), `search_${s.id}`, {})) : ["error", 0];
      const [write] = await timed(() => c.callTool(mcpUrl(s.id), `update_${s.id}`, {}));
      rows.push({ ...base, read, write, firstMs, warmMs });
    }
  };
  for (let i = 0; i < people.length; i += 16) await Promise.all(people.slice(i, i + 16).map(worker));
  return rows;
}

const granted = (r: Row, a: Action) => (a === "read" ? r.read : r.write) === "allowed";

/** Live enforcement vs what a policy predicts. */
function fidelity(rows: Row[], predict: (sub: string, server: string, a: Action) => boolean) {
  let checked = 0, mismatches = 0;
  for (const r of rows) for (const a of ["read", "write"] as const) { checked++; if (granted(r, a) !== predict(r.sub, r.server, a)) mismatches++; }
  return { checked, mismatches };
}

function grantSet(rows: Row[]): Set<string> {
  const s = new Set<string>();
  for (const r of rows) for (const a of ["read", "write"] as const) if (granted(r, a)) s.add(`${r.sub}|${scopeOf(r.server, a)}`);
  return s;
}

/** Group-rule grants compared with ontology truth, analytically, for one ontology state. */
function drift(o: Ontology, rules: GroupRules) {
  const over: string[] = [], under: string[] = [];
  for (const p of o.people.values()) {
    const truth = p.active ? entitlements(o, p, APP) : new Set<string>();
    const grp = groupGrants(rules, o, p.sub);
    for (const s of grp) if (!truth.has(s)) over.push(`${p.sub}|${s}`);
    for (const s of truth) if (!grp.has(s)) under.push(`${p.sub}|${s}`);
  }
  return { over, under };
}

function denialCategory(why: string): string {
  if (/not approved/.test(why)) return "Client not approved for domain";
  if (/clearance/.test(why)) return "Classification above clearance";
  if (/contractors never write/.test(why)) return "Contractor write";
  if (/writes need membership/.test(why)) return "Job writes it, unit doesn't steward it";
  if (/does not produce/.test(why)) return "Job doesn't write it";
  if (/does not consume/.test(why)) return "No stewardship or job need";
  if (/not active/.test(why)) return "Inactive";
  return "Other";
}

function overGrantReasons(o: Ontology, keys: string[]) {
  const counts: Record<string, number> = {};
  for (const k of keys) {
    const [sub, scope] = k.split("|") as [string, string];
    const [domain, action] = scope.split(":") as [string, Action];
    const p = o.people.get(sub)!;
    const cat = p.active ? (p.unit === "sales-central" && action === "read" ? "Other" : denialCategory(decide(o, p, APP, domain, action).why.join(" "))) : "Inactive";
    counts[cat] = (counts[cat] ?? 0) + 1;
  }
  return counts;
}

function pct(xs: number[], q: number) {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? +s[Math.min(s.length - 1, Math.floor(q * s.length))]!.toFixed(2) : 0;
}

// ---------------- run ----------------

const started = Date.now();
const rules0 = compileGroupRules(t0, APP);

// A. t0, IdP backed by the ontology
const auditStartA = stack.idp.directory.audit.length;
const runA = await sweep(ref.o);
const exchangesA = stack.idp.directory.audit.length - auditStartA;
const fidA = fidelity(runA, (sub, server, a) => decide(ref.o, ref.o.people.get(sub)!, APP, server, a).granted);

// Matrix: job function x server, share of people with read / write
const fns = [...ref.o.functions.values()];
const matrix = fns.map((f) => {
  const rs = runA.filter((r) => r.fn === f.id);
  const people = new Set(rs.map((r) => r.sub)).size;
  return {
    fn: f.name,
    people,
    contractors: new Set(rs.filter((r) => r.employment === "contractor").map((r) => r.sub)).size,
    cells: ref.o.servers.map((s) => {
      const x = rs.filter((r) => r.server === s.id);
      return { server: s.id, read: x.filter((r) => granted(r, "read")).length / x.length, write: x.filter((r) => granted(r, "write")).length / x.length };
    }),
  };
});

// Why denials happen (ontology, t0)
const denials: Record<string, number> = {};
for (const p of ref.o.people.values()) for (const s of ref.o.servers) for (const a of ["read", "write"] as const) {
  const v = decide(ref.o, p, APP, s.domain, a);
  if (!v.granted) { const c = denialCategory(v.why.join(" ")); denials[c] = (denials[c] ?? 0) + 1; }
}

// Explanations from the IdP policy, on the t0 org
const explain = (sub: string, server: string, scope: string) => {
  const d = stack.idp.directory.policy({ user: { sub, email: "", name: "", groups: [] }, clientId: APP, audience: stack.urls.asIssuer, resource: mcpUrl(server), requested: new Set([scope]) });
  const p = ref.o.people.get(sub)!;
  return { who: `${ref.o.functions.get(p.fn)!.name}${p.employment === "contractor" ? " (contractor)" : ""}, ${ref.o.units.get(p.unit)!.name}`, scope, allowed: d.allowed, why: d.why ?? [("reason" in d && d.reason) || ""] };
};
const firstOf = (f: (p: Person) => boolean) => [...ref.o.people.values()].find((p) => p.active && f(p))!.sub;
const examples = [
  explain(firstOf((p) => p.fn === "account-exec" && p.unit === "sales-east"), "quotes", "quotes:write"),
  explain(firstOf((p) => p.fn === "sales-ops-analyst" && p.employment === "employee"), "billing", "billing:read"),
  explain(firstOf((p) => p.fn === "sales-manager"), "pricing", "pricing:write"),
  explain(firstOf((p) => p.fn === "engineer" && p.employment === "contractor"), "code", "code:write"),
  explain(firstOf((p) => p.fn === "hr-partner"), "hr", "hr:read"),
  explain(firstOf((p) => p.fn === "support-agent"), "wiki", "wiki:write"),
];

// Tensions: the job definition says an employee needs this data, another fact says no.
// Contractor limits are intended, so contractors are left out.
const tensions: Record<string, number> = {};
for (const p of ref.o.people.values()) {
  const fn = ref.o.functions.get(p.fn)!;
  for (const s of ref.o.servers) for (const a of ["read", "write"] as const) {
    const needs = a === "read" ? fn.consumes.includes(s.domain) : fn.produces.includes(s.domain);
    const v = decide(ref.o, p, APP, s.domain, a);
    if (needs && !v.granted && p.employment === "employee") { const k = `${fn.name} → ${s.domain}:${a} · ${denialCategory(v.why.join(" "))}`; tensions[k] = (tensions[k] ?? 0) + 1; }
  }
}

// Same people under department group rules at t0 (analytic)
const t0Drift = drift(t0, rules0);
const ontologyGrantsT0 = grantSet(runA).size;

// B. a quarter of org change, event by event
const timeline: { event: string; label: string; factEdits: number; touched: number; over: number; under: number; staleRuleRows: number }[] = [
  { event: "t0", label: "Rules written", factEdits: 0, touched: 0, over: t0Drift.over.length, under: t0Drift.under.length, staleRuleRows: 0 },
];
for (const ev of QUARTER) {
  const touched = ev.apply(ref.o).length;
  const d = drift(ref.o, rules0);
  const fresh = compileGroupRules(ref.o, APP);
  let stale = 0;
  for (const unit of new Set([...fresh.keys(), ...rules0.keys()])) {
    const a = [...(fresh.get(unit) ?? [])].sort().join(), b = [...(rules0.get(unit) ?? [])].sort().join();
    if (a !== b) stale++;
  }
  timeline.push({ event: ev.id, label: ev.label, factEdits: ev.factEdits, touched, over: d.over.length, under: d.under.length, staleRuleRows: stale });
}

// C. after the quarter, live, ontology-backed IdP (same running stack, mutated ontology)
const runB = await sweep(ref.o);
const fidB = fidelity(runB, (sub, server, a) => decide(ref.o, ref.o.people.get(sub)!, APP, server, a).granted);

// D. after the quarter, live, IdP switched to the stale department rules
stack.idp.directory.policy = groupPolicy(stack.urls, ref, rules0);
const runC = await sweep(ref.o);
const fidC = fidelity(runC, (sub, server, a) => groupGrants(rules0, ref.o, sub).has(scopeOf(server, a)));
const liveTruth = grantSet(runB), liveGroup = grantSet(runC);
const liveOver = [...liveGroup].filter((k) => !liveTruth.has(k));
const liveUnder = [...liveTruth].filter((k) => !liveGroup.has(k));

const firstMs = runA.filter((r) => r.read === "allowed").map((r) => r.firstMs);
const warmMs = runA.filter((r) => r.read === "allowed").map((r) => r.warmMs);

const results = {
  generatedAt: new Date().toISOString(),
  durationSec: +((Date.now() - started) / 1000).toFixed(1),
  org: {
    people: t0.people.size,
    contractors: [...t0.people.values()].filter((p) => p.employment === "contractor").length,
    units: t0.units.size,
    functions: t0.functions.size,
    domains: [...t0.domains.values()].map((d) => ({ id: d.id, name: d.name, classification: d.classification, steward: t0.units.get(d.steward)!.name })),
    servers: t0.servers.length,
  },
  policySize: { ontologyRules: 6, ontologyFacts: t0.units.size + t0.functions.size + t0.domains.size + t0.apps.size, groupRuleRows: ruleCount(rules0) },
  liveRuns: {
    t0Ontology: { toolCalls: runA.length * 2 + warmMs.length, decisionsChecked: fidA.checked, mismatches: fidA.mismatches, tokenExchanges: exchangesA },
    afterQuarterOntology: { decisionsChecked: fidB.checked, mismatches: fidB.mismatches },
    afterQuarterGroupRules: { decisionsChecked: fidC.checked, mismatches: fidC.mismatches, overGrants: liveOver.length, underGrants: liveUnder.length },
  },
  latencyMs: { firstAccessP50: pct(firstMs, 0.5), firstAccessP95: pct(firstMs, 0.95), warmP50: pct(warmMs, 0.5), warmP95: pct(warmMs, 0.95) },
  t0: {
    ontologyGrants: ontologyGrantsT0,
    groupGrants: ontologyGrantsT0 + t0Drift.over.length,
    groupOverGrants: t0Drift.over.length,
    groupOverGrantReasons: overGrantReasons(t0, t0Drift.over),
    denialReasons: denials,
  },
  matrix,
  servers: ref.o.servers.map((s) => s.id),
  timeline,
  afterQuarter: { overGrantReasons: overGrantReasons(ref.o, liveOver), underGrantUnits: Object.entries(liveUnder.reduce<Record<string, number>>((m, k) => { const u = ref.o.units.get(ref.o.people.get(k.split("|")[0]!)!.unit)!.name; m[u] = (m[u] ?? 0) + 1; return m; }, {})) },
  examples,
  tensions: Object.entries(tensions).sort((x, y) => y[1] - x[1]),
};

mkdirSync(new URL("../../results/", import.meta.url), { recursive: true });
writeFileSync(new URL("../../results/ontology-study.json", import.meta.url), JSON.stringify(results, null, 2));
console.log(JSON.stringify({ ...results, matrix: undefined, examples: undefined }, null, 2));
await stack.close();
