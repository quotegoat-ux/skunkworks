// Derives MCP access from the ontology. Every grant and denial carries the facts behind it,
// so the IdP's audit log can say *why*, not just *what*.

import type { ResourceDef } from "../catalog.ts";
import type { IdpDirectory, Policy, User } from "../idp.ts";
import type { StackUrls } from "../constants.ts";
import { lineage, rank, scopeOf, type Classification, type Ontology, type Person } from "./model.ts";

export type Action = "read" | "write";
export interface Verdict {
  granted: boolean;
  why: string[];
}

export function effectiveClearance(o: Ontology, p: Person): Classification {
  const c = o.functions.get(p.fn)!.clearance;
  // Contractors are capped at "internal" whatever their job function says.
  return p.employment === "contractor" && rank(c) > rank("internal") ? "internal" : c;
}

/** The rules, in order. The first failing gate explains a denial. */
export function decide(o: Ontology, p: Person, appId: string, domainId: string, action: Action): Verdict {
  const fn = o.functions.get(p.fn)!;
  const domain = o.domains.get(domainId)!;
  const app = o.apps.get(appId);
  const units = lineage(o, p.unit);
  const unitPath = units.map((u) => u.name).join(" ⊂ ");

  if (!p.active) return { granted: false, why: ["person is not active"] };
  if (!app?.approvedFor.includes(domainId)) return { granted: false, why: [`${app?.name ?? appId} is not approved for ${domain.name}`] };

  const clearance = effectiveClearance(o, p);
  if (rank(clearance) < rank(domain.classification)) {
    return { granted: false, why: [`${domain.name} is ${domain.classification}; ${p.employment} ${fn.name} clearance is ${clearance}`] };
  }

  const steward = units.find((u) => u.id === domain.steward);
  if (action === "read") {
    if (steward) return { granted: true, why: [`member of ${unitPath}`, `${steward.name} stewards ${domain.name}`] };
    if (fn.consumes.includes(domainId)) return { granted: true, why: [`${fn.name} consumes ${domain.name}`] };
    return { granted: false, why: [`not in ${domain.name}'s stewarding unit and ${fn.name} does not consume it`] };
  }

  if (p.employment === "contractor") return { granted: false, why: ["contractors never write"] };
  if (!fn.produces.includes(domainId)) return { granted: false, why: [`${fn.name} does not produce ${domain.name}`] };
  if (!steward) return { granted: false, why: [`${fn.name} produces ${domain.name}, but writes need membership in its steward ${o.units.get(domain.steward)!.name}`] };
  return { granted: true, why: [`${fn.name} produces ${domain.name}`, `member of ${unitPath} (steward ${steward.name})`] };
}

/** Everything a person may do, as scope strings. This is the ontology's ground truth. */
export function entitlements(o: Ontology, p: Person, appId: string): Set<string> {
  const out = new Set<string>();
  for (const s of o.servers) for (const a of ["read", "write"] as const) if (decide(o, p, appId, s.domain, a).granted) out.add(scopeOf(s.domain, a));
  return out;
}

// ---------- plugging the ontology into the IdP ----------

export function resourceMap(urls: StackUrls, o: Ontology): Map<string, string> {
  return new Map(o.servers.map((s) => [`${urls.mcpOrigin}/mcp/${s.id}`, s.domain]));
}

export function toUser(p: Person): User {
  return { sub: p.sub, email: p.email, name: p.name, groups: [p.unit], disabled: !p.active };
}

/** The IdP reads the *current* ontology on every exchange, so org changes apply at the next token. */
export function ontologyPolicy(urls: StackUrls, ref: { o: Ontology }): Policy {
  return (req) => {
    const o = ref.o;
    const domain = resourceMap(urls, o).get(req.resource);
    if (!domain || req.audience !== urls.asIssuer) return { allowed: false, reason: "unknown MCP server" };
    const p = o.people.get(req.user.sub);
    if (!p) return { allowed: false, reason: "unknown person" };
    const wanted = req.requested ? [...req.requested] : [scopeOf(domain, "read"), scopeOf(domain, "write")];
    const granted = new Set<string>();
    const why: string[] = [];
    for (const scope of wanted) {
      const action = scope.split(":")[1] as Action;
      if (scope.split(":")[0] !== domain || (action !== "read" && action !== "write")) continue;
      const v = decide(o, p, req.clientId, domain, action);
      why.push(`${scope}: ${v.granted ? "granted" : "denied"} (${v.why.join("; ")})`);
      if (v.granted) granted.add(scope);
    }
    return granted.size ? { allowed: true, scopes: granted, why } : { allowed: false, reason: why.join(" | ") || "nothing requested", why };
  };
}

export function ontologyDirectory(urls: StackUrls, ref: { o: Ontology }): IdpDirectory {
  // Users are a live view over the ontology's people.
  const users = { get: (sub: string) => { const p = ref.o.people.get(sub); return p && toUser(p); } };
  return { users, policy: ontologyPolicy(urls, ref), audit: [] };
}

/** One MCP resource per data domain, each with a read tool and a write tool. */
export function ontologyResources(o: Ontology): ResourceDef[] {
  return o.servers.map((s) => ({
    path: `/mcp/${s.id}`,
    name: s.name,
    scopes: [scopeOf(s.domain, "read"), scopeOf(s.domain, "write")],
    baseScopes: [scopeOf(s.domain, "read")],
    tools: [
      { name: `search_${s.id}`, description: `Search ${s.name}`, requiredScopes: [scopeOf(s.domain, "read")], inputSchema: { type: "object" }, run: () => ({ hits: 3 }) },
      { name: `update_${s.id}`, description: `Change a record in ${s.name}`, requiredScopes: [scopeOf(s.domain, "write")], inputSchema: { type: "object" }, run: (_a, c) => ({ updatedBy: c.email }) },
    ],
  }));
}
