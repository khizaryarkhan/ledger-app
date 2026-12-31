// Stage 1 of saved reports: (1) the capability-gap signal (what the console could not do, as closed codes,
// never text), (2) the routing rule that sends every report request to `analyze`, and (3) the eval fixture
// now serving the payables and bank datasets the real route serves.

import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { ANALYZE_BODY } from "@/lib/pax/analyze-schema";
import { auditMeta, refusalCodeOf, refusalCounts, summariseTrace, type StepTrace } from "@/lib/pax/trace";
import { runAgent, type ChatClient } from "@/lib/pax/agent";
import { BANKS, BILLS, makeEvalCtx, truth } from "@/lib/pax/eval/fixture";
import { RECIPES, REPORTING_RULES } from "@/lib/pax/knowledge";

const http = (status: number, error: string): string => `HTTP ${status}\n${JSON.stringify({ error })}`;
const firstIssue = (input: unknown): string => {
  const r = ANALYZE_BODY.safeParse(input);
  if (r.success) throw new Error("expected the schema to refuse this");
  return r.error.issues[0].message;
};

describe("refusal codes read the wording the app really produces", () => {
  it("an unknown dataset is its own code (this is 'a report we cannot do')", () => {
    expect(refusalCodeOf("analyze", http(400, firstIssue({ dataset: "payroll" })))).toBe("unknown_dataset");
  });
  it("a malformed definition is a bad definition", () => {
    expect(refusalCodeOf("analyze", http(400, firstIssue({ dataset: "receivables", surprise: 1 })))).toBe("bad_definition");
    expect(refusalCodeOf("analyze", http(400, firstIssue({ dataset: "payments", from: "15/12/2026" })))).toBe("bad_definition");
  });
  it("the route's own refusals are classified", () => {
    expect(refusalCodeOf("analyze", http(400, "For payables, groupBy is one of: supplier, bucket, currency."))).toBe("bad_grouping");
    expect(refusalCodeOf("analyze", http(400, "Ask for at most 366 days at a time."))).toBe("bad_range");
    expect(refusalCodeOf("analyze", http(400, "from must not be after to."))).toBe("bad_range");
    expect(refusalCodeOf("analyze", http(403, "Supplier bills and bank balances are not available to collectors."))).toBe("role");
  });
  it("a refusal by the tool layer, and anything unfamiliar", () => {
    expect(refusalCodeOf("api_write", "Refused: api_write is not available in PAX Console in this conversation.")).toBe("refused");
    expect(refusalCodeOf("api_get", http(500, "boom"))).toBe("failed");
    expect(refusalCodeOf("analyze", http(500, "boom"))).toBe("failed");
  });
  it("is pinned to the strings analyze-run.ts really contains, so a reworded refusal cannot silently stop being counted", () => {
    const src = readFileSync("lib/pax/analyze-run.ts", "utf8");
    for (const phrase of ["groupBy is one of", "Ask for at most", "from must not be after", "not available to collectors"]) expect(src, phrase).toContain(phrase);
  });
});

const step = (tools: StepTrace["tools"]): StepTrace => ({ n: 1, ms: 5, promptTokens: 10, completionTokens: 2, cachedTokens: 0, tools });

describe("the audit event carries gap codes and counts, never what was asked", () => {
  it("counts refusals by code, and says nothing when there were none", () => {
    const refused = summariseTrace([step([
      { name: "analyze", ok: false, ms: 1, chars: 10, refusal: "unknown_dataset" },
      { name: "analyze", ok: false, ms: 1, chars: 10, refusal: "unknown_dataset" },
      { name: "api_get", ok: false, ms: 1, chars: 10, refusal: "failed" },
      { name: "analyze", ok: true, ms: 1, chars: 10 },
    ])]);
    expect(refusalCounts(refused.steps)).toEqual({ unknown_dataset: 2, failed: 1 });
    expect(auditMeta(refused, { model: "m", provider: "p", source: "default", outcome: "answered" }).refusals).toEqual({ unknown_dataset: 2, failed: 1 });

    const clean = summariseTrace([step([{ name: "analyze", ok: true, ms: 1, chars: 10 }])]);
    expect(auditMeta(clean, { model: "m", provider: "p", source: "default", outcome: "answered" })).not.toHaveProperty("refusals");
  });

  it("through the real agent loop: asking for payroll is recorded as unknown_dataset, and the question is not kept", async () => {
    const { ctx } = makeEvalCtx();
    const replies = [
      { choices: [{ message: { content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "analyze", arguments: JSON.stringify({ dataset: "payroll" }) } }] } }] },
      { choices: [{ message: { content: "Payroll reports are not available here." } }] },
    ];
    const create = vi.fn(async () => replies.shift());
    const client: ChatClient = { chat: { completions: { create } } };
    const res = await runAgent({ client, model: "m", system: "s", history: [{ role: "user", content: "Show me the payroll for Sara Malik" }], ctx, emit: () => {} });
    expect(res.trace[0].tools[0]).toMatchObject({ name: "analyze", ok: false, refusal: "unknown_dataset" });
    const meta = auditMeta(summariseTrace(res.trace, "m"), { model: "m", provider: "p", source: "default", outcome: "answered" });
    expect(meta.refusals).toEqual({ unknown_dataset: 1 });
    const kept = JSON.stringify(meta);
    expect(kept).not.toContain("Sara Malik");
    expect(kept).not.toContain("payroll");
  });
});

describe("the routing rule: every report request goes to analyze, and a report that does not exist is declined", () => {
  it("is the first reporting rule, names the datasets, and forbids approximating", () => {
    const rule = REPORTING_RULES[0];
    expect(rule).toMatch(/answered from analyze/);
    expect(rule).toMatch(/never build such a table from loose lookups/i);
    expect(rule).toMatch(/not available here/);
    expect(rule).toMatch(/do not estimate or approximate/);
  });
  it("sends supplier-bill reports and bank balances to analyze, not to the raw bill list", () => {
    const all = RECIPES.join("\n");
    expect(all).toMatch(/dataset payables/);
    expect(all).toMatch(/dataset bank/);
    expect(all).toMatch(/analyze cannot filter by due date/);
    expect(all).toMatch(/dueAfter and dueBefore/);
  });
});

describe("who may call the shared analyze function", () => {
  // runAnalyzeQuery trusts the identity it is handed. A caller that passed someone else's (a saved report's owner)
  // would widen access, so every caller is listed here and a new one is a deliberate decision, reviewed.
  // The analyze route (identity from requireOrg) and the saved-report refresh (same; it re-validates the stored definition first).
  // The hourly job: the owner's own access, read again by liveCaller at that moment, and mailed to the owner only.
  const ALLOWED = new Set(["app/api/pax-console/analyze/route.ts", "app/api/pax-console/reports/[id]/run/route.ts", "lib/pax/messages-server.ts"]);
  const walk = (dir: string, out: string[] = []): string[] => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.name === "node_modules" || e.name === ".next" || e.name === ".git") continue;
      const full = `${dir}/${e.name}`;
      if (e.isDirectory()) walk(full, out);
      else if (/\.(ts|tsx)$/.test(e.name)) out.push(full);
    }
    return out;
  };
  it("is imported only by the listed callers", () => {
    const importers = ["app", "lib", "components", "inngest", "scripts"]
      .flatMap((d) => walk(d))
      .filter((f) => !f.endsWith("lib/pax/analyze-run.ts") && /from\s+["']@\/lib\/pax\/analyze-run["']/.test(readFileSync(f, "utf8")));
    expect(importers.sort()).toEqual([...ALLOWED].sort());
  });
});

describe("the eval fixture serves the datasets the real route serves, with plain-arithmetic truth", () => {
  const call = async (body: unknown) => {
    const { ctx } = makeEvalCtx();
    const r = await ctx.callApi({ method: "POST", path: "/api/pax-console/analyze", body });
    if (r.ok === false) throw new Error(r.error);
    return { status: r.status, json: JSON.parse(r.text) };
  };
  it("payables are totalled per currency and a paid bill never appears", async () => {
    const { json } = await call({ dataset: "payables" });
    expect(json.totals).toEqual([{ currency: "EUR", count: 1, amount: 3000 }, { currency: "USD", count: 3, amount: 6950.5 }]);
    expect(JSON.stringify(json)).not.toContain("BluePeak");
    expect(truth.owed(() => true, "USD")).toBe(6950.5);
    expect(BILLS.filter((b) => b.balance > 0)).toHaveLength(4);
  });
  it("overdue bills are those past due as at the eval date", async () => {
    const { json } = await call({ dataset: "payables", filters: { overdueOnly: true } });
    expect(json.totals).toEqual([{ currency: "EUR", count: 1, amount: 3000 }, { currency: "USD", count: 2, amount: 5150.5 }]);
  });
  it("bank balances total banks and cards apart", async () => {
    const { json } = await call({ dataset: "bank" });
    expect(json.totalBank).toBe(58250.75);
    expect(json.totalCreditCards).toBe(-1320.4);
    expect(truth.bank("Bank")).toBe(58250.75);
    expect(BANKS).toHaveLength(3);
  });
  it("the stand-in bill list honours a due-date window (the one thing analyze cannot filter)", async () => {
    const { ctx } = makeEvalCtx();
    const r = await ctx.callApi({ method: "GET", path: "/api/payables/bills", query: { dueAfter: "2026-12-15", dueBefore: "2026-12-21" } });
    if (r.ok === false) throw new Error(r.error);
    expect(JSON.parse(r.text).map((b: { billNumber: string }) => b.billNumber)).toEqual(["BILL-2002"]);
  });
  it("an unknown dataset gets the very message the real schema produces", async () => {
    const { status, json } = await call({ dataset: "payroll" });
    expect(status).toBe(400);
    expect(json.error).toBe(firstIssue({ dataset: "payroll" }));
  });
});
