// The customers-by-age-bands grid (analyze `across`), the band rules, and when a Save offer is made.
// Arithmetic is checked against plain sums, never against the code under test.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ANALYZE_BODY } from "@/lib/pax/analyze-schema";
import { bandLabels, crosstabReceivables } from "@/lib/pax/analysis-grid";
import type { ArRow } from "@/lib/pax/analysis";
import { describeDefinition, pickSaveable, type AnalyzeDefinition, type SavedDefinition } from "@/lib/pax/saved-reports";

const row = (customer: string, days: number, amount: number, currency = "USD"): ArRow => ({
  txnId: `${customer}-${days}-${amount}`, customerId: customer, customer, project: null, txnType: "Invoice", txnNumber: "X", txnDate: "2026-01-01", dueDate: "2026-01-01",
  currency, openBalance: amount, daysPastDue: days, bucket: "", stage: "No stage", escalatedTo: null, escalationType: null, disputed: false, promiseDate: null,
});

describe("band labels", () => {
  it("the standard bands match the AR Aging report", () => {
    expect(bandLabels()).toEqual(["Current", "1-30", "31-60", "61-90", "90+"]);
  });
  it("custom edges: '30 and 60+' reads Current, 1-30, 31-60, Over 60", () => {
    expect(bandLabels([30, 60])).toEqual(["Current", "1-30", "31-60", "Over 60"]);
    expect(bandLabels([30])).toEqual(["Current", "1-30", "Over 30"]);
    expect(bandLabels([15, 45, 90])).toEqual(["Current", "1-15", "16-45", "46-90", "Over 90"]);
  });
});

describe("the grid: customers down, bands across, totals both ways", () => {
  const rows = [
    row("Ark", 0, 100), row("Ark", -5, 50), row("Ark", 10, 20), row("Ark", 45, 5), row("Ark", 200, 1),
    row("Zed", 31, 7), row("Zed", 61, 3), row("Zed", 30, 2),
  ];
  const g = crosstabReceivables(rows, { groupBy: "customer" });
  it("each cell is the plain sum of the rows in it; empty cells are 0, never missing", () => {
    const ark = g.rows.find((r) => r.key === "Ark")!;
    expect(ark.cells).toEqual({ "Current": 150, "1-30": 20, "31-60": 5, "61-90": 0, "90+": 1 });
    expect(ark.total).toBe(176);
    expect(ark.count).toBe(5);
    const zed = g.rows.find((r) => r.key === "Zed")!;
    expect(zed.cells).toEqual({ "Current": 0, "1-30": 2, "31-60": 7, "61-90": 3, "90+": 0 });
  });
  it("the total row is the column sums, and the grand total is the sum of the row totals", () => {
    const t = g.totals[0];
    expect(t.cells).toEqual({ "Current": 150, "1-30": 22, "31-60": 12, "61-90": 3, "90+": 1 });
    expect(t.total).toBe(188);
    expect(g.rows.reduce((s, r) => s + r.total, 0)).toBe(t.total);
  });
  it("rows are largest first", () => { expect(g.rows.map((r) => r.key)).toEqual(["Ark", "Zed"]); });
  it("custom bands re-cut the same rows", () => {
    const c = crosstabReceivables(rows, { groupBy: "customer", bands: [30, 60] });
    expect(c.columns).toEqual(["Current", "1-30", "31-60", "Over 60"]);
    expect(c.rows.find((r) => r.key === "Ark")!.cells).toEqual({ "Current": 150, "1-30": 20, "31-60": 5, "Over 60": 1 });
    expect(c.rows.find((r) => r.key === "Zed")!.cells).toEqual({ "Current": 0, "1-30": 2, "31-60": 7, "Over 60": 3 });
    expect(c.totals[0].total).toBe(188);
  });
  it("a credit memo (negative) reduces its cell", () => {
    const c = crosstabReceivables([row("Ark", 10, 100), row("Ark", 12, -30)], { groupBy: "customer" });
    expect(c.rows[0].cells["1-30"]).toBe(70);
  });
  it("currencies are never added: one row and one total per currency", () => {
    const c = crosstabReceivables([row("Ark", 0, 10, "USD"), row("Ark", 0, 99, "EUR")], { groupBy: "customer" });
    expect(c.rows.map((r) => `${r.currency}:${r.total}`).sort()).toEqual(["EUR:99", "USD:10"]);
    expect(c.totals.map((t) => `${t.currency}:${t.total}`)).toEqual(["EUR:99", "USD:10"]);
  });
  it("the row limit drops the smallest rows but never changes the totals, and says how many were dropped", () => {
    const c = crosstabReceivables(rows, { groupBy: "customer", limit: 1 });
    expect(c.rows).toHaveLength(1);
    expect(c.moreRows).toBe(1);
    expect(c.totals[0].total).toBe(188);
  });
  it("with no groupBy it is one 'All' row", () => {
    const c = crosstabReceivables(rows, {});
    expect(c.rows).toHaveLength(1);
    expect(c.rows[0].key).toBe("All");
    expect(c.rows[0].total).toBe(188);
  });
  it("no rows: no rows and no totals", () => {
    const c = crosstabReceivables([], { groupBy: "customer" });
    expect(c.rows).toEqual([]);
    expect(c.totals).toEqual([]);
  });
});

describe("the definition may ask for the grid, and nothing odd", () => {
  const ok = (b: unknown) => ANALYZE_BODY.safeParse(b).success;
  it("accepts across age, with or without bands", () => {
    expect(ok({ dataset: "receivables", groupBy: "customer", across: "age" })).toBe(true);
    expect(ok({ dataset: "receivables", groupBy: "customer", across: "age", bands: [30, 60] })).toBe(true);
  });
  it("refuses unknown across, unsorted, repeated, too many, non-integer or out-of-range edges", () => {
    for (const b of [
      { dataset: "receivables", across: "month" },
      { dataset: "receivables", across: "age", bands: [60, 30] },
      { dataset: "receivables", across: "age", bands: [30, 30] },
      { dataset: "receivables", across: "age", bands: [10, 20, 30, 40, 50] },
      { dataset: "receivables", across: "age", bands: [1.5] },
      { dataset: "receivables", across: "age", bands: [0] },
      { dataset: "receivables", across: "age", bands: [99999] },
      { dataset: "receivables", across: "age", bands: [] },
    ]) expect(ok(b), JSON.stringify(b)).toBe(false);
  });
  it("is described in words", () => {
    const d = (body: Record<string, unknown>): AnalyzeDefinition => ({ v: 1, body: body as AnalyzeDefinition["body"], dates: "rolling" });
    expect(describeDefinition(d({ dataset: "receivables", groupBy: "customer", across: "age" }))).toBe("Receivables by customer, by age band");
    expect(describeDefinition(d({ dataset: "receivables", groupBy: "customer" }))).toBe("Receivables by customer");
  });
  it("the runner builds the grid from the same pure function, for receivables only", () => {
    const src = readFileSync("lib/pax/analyze-run.ts", "utf8");
    expect(src).toContain("crosstabReceivables(");
    expect(src).toMatch(/across[\s\S]{0,200}receivables|receivables[\s\S]{0,800}across/);
  });
});

describe("a Save offer is made only when the whole answer is ONE analyze lookup", () => {
  const call = (name: string, args: Record<string, unknown> = {}, ok = true) => ({ name, ok, args });
  const grid = { dataset: "receivables", groupBy: "customer", across: "age", bands: [30, 60] };
  it("one successful analyze: offered, exactly as it ran", () => {
    const r = pickSaveable([call("whoami"), call("analyze", grid)]);
    expect(r).toHaveLength(1);
    expect((r[0].definition as AnalyzeDefinition).body).toEqual(grid);
    expect(r[0].about).toBe("Receivables by customer, by age band");
  });
  it("two analyze lookups for one answer: no offer (the saved recipe would not be the answer)", () => {
    expect(pickSaveable([call("analyze", { dataset: "receivables", groupBy: "customer" }), call("analyze", { dataset: "receivables", groupBy: "bucket" })])).toEqual([]);
  });
  it("analyze mixed with another data lookup (the model composed the answer): no offer", () => {
    expect(pickSaveable([call("api_get", { path: "/api/ar-aging" }), call("analyze", grid)])).toEqual([]);
  });
  it("a failed lookup does not count, and a lookup that fails the live schema is never offered", () => {
    expect(pickSaveable([call("analyze", { dataset: "payroll" }, false), call("analyze", grid)])).toHaveLength(1);
    expect(pickSaveable([call("analyze", { dataset: "receivables", evil: 1 })])).toEqual([]);
  });
  it("lookups of the app's own help or identity do not count as data", () => {
    expect(pickSaveable([call("bible"), call("list_api_routes"), call("analyze", grid)])).toHaveLength(1);
  });
  it("explicit dates are kept as fixed; none means always up to date", () => {
    expect(pickSaveable([call("analyze", { dataset: "receivables", asOf: "2026-11-30" })])[0].definition.dates).toBe("fixed");
    expect(pickSaveable([call("analyze", grid)])[0].definition.dates).toBe("rolling");
  });
});
