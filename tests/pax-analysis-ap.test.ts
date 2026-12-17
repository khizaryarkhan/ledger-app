import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { apBucket, summariseBank, summarisePayables, toApRows, type RawBill } from "@/lib/pax/analysis-ap";
import { paxToolDefs } from "@/lib/pax/tools";

const bill = (over: Partial<RawBill>): RawBill => ({
  supplier: "Acme", billNumber: "B1", reference: null, billDate: "2026-11-01", dueDate: "2026-12-01",
  currency: "USD", total: 100, balance: 100, approval: null, ...over,
});

describe("payables summary", () => {
  const rows = toApRows([
    bill({ supplier: "Acme", billNumber: "B1", balance: 500, dueDate: "2026-12-30" }),
    bill({ supplier: "Zed", billNumber: "B2", balance: 900, dueDate: "2026-10-01" }),
    bill({ supplier: "Acme", billNumber: "B3", balance: 250.5, dueDate: "2026-11-20" }),
    bill({ supplier: "Paid", billNumber: "B4", balance: 0 }),
    bill({ supplier: "Euro", billNumber: "B5", balance: 40, currency: "EUR" }),
  ], "2026-12-17");

  it("leaves out settled bills and ages the rest from the due date", () => {
    expect(rows.map((r) => r.billNumber).sort()).toEqual(["B1", "B2", "B3", "B5"]);
    expect(rows.find((r) => r.billNumber === "B2")?.bucket).toBe("61-90 overdue");
    expect(rows.find((r) => r.billNumber === "B1")?.bucket).toBe("Not yet due");
    expect(apBucket(0, true)).toBe("Not yet due");
    expect(apBucket(5, false)).toBe("Not yet due");
  });

  it("lists the largest bills first and never adds currencies", () => {
    const s = summarisePayables(rows, { limit: 2 });
    expect(s.rows.map((r) => r.billNumber)).toEqual(["B2", "B1"]);
    expect(s.moreRows).toBe(2);
    expect(s.totals).toEqual([{ currency: "EUR", count: 1, amount: 40 }, { currency: "USD", count: 3, amount: 1650.5 }]);
  });

  it("groups by supplier and filters to overdue or one supplier", () => {
    const g = summarisePayables(rows, { groupBy: "supplier" });
    expect(g.groups.find((x) => x.key === "Acme")?.amount).toBe(750.5);
    expect(g.rows).toEqual([]);
    expect(summarisePayables(rows, { overdueOnly: true }).matched).toBe(3);
    expect(summarisePayables(rows, { supplier: "acm" }).matched).toBe(2);
  });
});

describe("bank summary", () => {
  it("totals banks and cards apart and rounds to cents", () => {
    const s = summariseBank([
      { name: "HSBC", code: null, type: "Bank", balance: 100.005 },
      { name: "Amex", code: null, type: "Credit Card", balance: -40 },
      { name: "Barclays", code: null, type: "Bank", balance: 20 },
    ]);
    expect(s.accounts.map((a) => a.name)).toEqual(["Amex", "Barclays", "HSBC"]);
    expect(s.totalBank).toBe(120.01);
    expect(s.totalCreditCards).toBe(-40);
  });
});

describe("the analyze tool and route offer them", () => {
  it("names the new datasets to the model", () => {
    const t = paxToolDefs().find((x) => x.function.name === "analyze")!;
    expect(JSON.stringify(t)).toContain("payables");
    expect(JSON.stringify(t)).toContain("bank");
  });
  it("keeps collectors out and checks the owning module", () => {
    // The work moved out of the route into lib/pax/analyze-run.ts (saved reports, Stage 1); the rule moved with it.
    const src = readFileSync("lib/pax/analyze-run.ts", "utf8");
    expect(src).toMatch(/role === "rep"\) return refuse\(bad/);
    expect(src).toMatch(/requireModule\(orgId, b\.dataset === "payables" \? "payables" : "accounting"\)/);
  });
});
