// What an MCP server hosts: one or more protected resources, each with its tools and scopes.

import { SCOPE_READ, SCOPE_WRITE } from "./constants.ts";

export interface Caller {
  account: string;
  email: string;
  clientId: string;
  scopes: Set<string>;
}

export interface ToolDef {
  name: string;
  description: string;
  requiredScopes: string[];
  inputSchema: Record<string, unknown>;
  run(args: Record<string, unknown>, caller: Caller): unknown;
}

export interface ResourceDef {
  /** Path on the MCP origin, e.g. "/mcp". The RFC 9728 resource identifier is origin + path. */
  path: string;
  name: string;
  /** Every scope the AS may issue for this resource. */
  scopes: string[];
  /** Minimal scopes advertised in PRM and the first 401 (MCP scope minimization). */
  baseScopes: string[];
  tools: ToolDef[];
}

interface Quote {
  id: string;
  customer: string;
  amount: number;
  createdBy: string;
}

export function quotesResource(): ResourceDef {
  const quotes: Quote[] = [
    { id: "q_1001", customer: "Initech", amount: 12500, createdBy: "seed" },
    { id: "q_1002", customer: "Globex", amount: 48000, createdBy: "seed" },
  ];
  return {
    path: "/mcp",
    name: "QuoteGoat Quotes (sketch)",
    scopes: [SCOPE_READ, SCOPE_WRITE],
    baseScopes: [SCOPE_READ],
    tools: [
      {
        name: "list_quotes",
        description: "List open sales quotes.",
        requiredScopes: [SCOPE_READ],
        inputSchema: { type: "object", properties: {} },
        run: () => ({ quotes }),
      },
      {
        name: "create_quote",
        description: "Create a sales quote for a customer.",
        requiredScopes: [SCOPE_WRITE],
        inputSchema: {
          type: "object",
          properties: { customer: { type: "string" }, amount: { type: "number" } },
          required: ["customer", "amount"],
        },
        run: (args, caller) => {
          const q: Quote = { id: `q_${1000 + quotes.length + 1}`, customer: String(args.customer), amount: Number(args.amount), createdBy: caller.email };
          quotes.push(q);
          return { quote: q };
        },
      },
    ],
  };
}
