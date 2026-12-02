// The usual alternative: IdP group rules keyed by department, written once by an admin.
// We compile them from the ontology at t0 the way a careful admin would: each department
// gets the union of what its members need, so nobody is blocked on day one. HR sync keeps
// group *membership* current afterwards, but nobody rewrites the rules.

import type { StackUrls } from "../constants.ts";
import type { IdpDirectory, Policy } from "../idp.ts";
import { scopeOf, type Ontology } from "./model.ts";
import { entitlements, resourceMap, toUser } from "./reasoner.ts";

/** department -> scopes */
export type GroupRules = Map<string, Set<string>>;

export function compileGroupRules(o: Ontology, appId: string): GroupRules {
  const rules: GroupRules = new Map();
  for (const p of o.people.values()) {
    if (!p.active) continue;
    const set = rules.get(p.unit) ?? new Set<string>();
    for (const s of entitlements(o, p, appId)) set.add(s);
    rules.set(p.unit, set);
  }
  return rules;
}

export function ruleCount(rules: GroupRules): number {
  // One admin rule row per (department, MCP server) with at least one scope.
  let n = 0;
  for (const scopes of rules.values()) n += new Set([...scopes].map((s) => s.split(":")[0])).size;
  return n;
}

export function groupGrants(rules: GroupRules, o: Ontology, sub: string): Set<string> {
  const p = o.people.get(sub);
  if (!p?.active) return new Set();
  return new Set(rules.get(p.unit) ?? []);
}

export function groupPolicy(urls: StackUrls, ref: { o: Ontology }, rules: GroupRules): Policy {
  return (req) => {
    const domain = resourceMap(urls, ref.o).get(req.resource);
    if (!domain) return { allowed: false, reason: "unknown MCP server" };
    const have = groupGrants(rules, ref.o, req.user.sub);
    const wanted = req.requested ?? new Set([scopeOf(domain, "read"), scopeOf(domain, "write")]);
    const scopes = new Set([...wanted].filter((s) => have.has(s)));
    return scopes.size
      ? { allowed: true, scopes, why: [`group rule for ${ref.o.people.get(req.user.sub)!.unit}`] }
      : { allowed: false, reason: `no group rule grants ${[...wanted].join(" ")}` };
  };
}

export function groupDirectory(urls: StackUrls, ref: { o: Ontology }, rules: GroupRules): IdpDirectory {
  const users = { get: (sub: string) => { const p = ref.o.people.get(sub); return p && toUser(p); } };
  return { users, policy: groupPolicy(urls, ref, rules), audit: [] };
}
