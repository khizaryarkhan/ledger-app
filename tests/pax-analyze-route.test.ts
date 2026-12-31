// Characterisation of POST /api/pax-console/analyze.
//
// Stage 1 of saved reports moves this route's body into a shared function so a saved report's
// Refresh can run the very same code. A move must change nothing, so this test pins what the
// route returns today for every dataset and every refusal, using synthetic rows and mocked
// collaborators (no database). It was written and its snapshots recorded against the route
// BEFORE the move; it must pass unchanged after it.

import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";

const state = vi.hoisted(() => ({
  session: { orgId: "org-1", role: "company_admin" as string | null, repId: null as string | null },
  scope: null as null | { invoiceIds: Set<string>; customerIds: Set<string>; projectIds: Set<string> },
  moduleOff: null as null | string,
  custom: null as null | { modules: Record<string, string> },
  rows: new Map<unknown, unknown[]>(),
  aging: { detail: [] as unknown[] },
  banks: [] as unknown[],
}));

vi.mock("@/lib/api", () => ({
  requireOrg: async () => ({ error: null, orgId: state.session.orgId, role: state.session.role, repId: state.session.repId, session: { user: { id: "u1" } } }),
  ok: (data: unknown) => NextResponse.json(data),
  bad: (message: string, status = 400) => NextResponse.json({ error: message }, { status }),
}));
vi.mock("@/lib/modules-server", () => ({
  requireModule: async () => (state.moduleOff ? { error: NextResponse.json({ error: state.moduleOff }, { status: 403 }) } : {}),
}));
vi.mock("@/lib/roles-server", () => ({ memberRole: async () => state.custom ?? null }));
vi.mock("@/lib/rep-scope", () => ({ getRepScope: async () => state.scope }));
vi.mock("@/lib/ar-aging", () => ({ computeArAging: async () => state.aging }));
vi.mock("@/lib/accounting/reconciliation", () => ({ bankAccounts: async () => state.banks }));
vi.mock("@/lib/format", async (orig) => ({ ...(await orig<object>()), today: () => "2026-12-15" }));
vi.mock("@/db", () => {
  const chain = (table: unknown) => {
    const c: any = {
      leftJoin: () => c,
      where: () => c,
      then: (res: any, rej: any) => Promise.resolve(state.rows.get(table) ?? []).then(res, rej),
    };
    return c;
  };
  return { db: { select: () => ({ from: (t: unknown) => chain(t) }) } };
});

import { apBills, customers, invoices, payments, projects } from "@/db/schema";
import { POST } from "@/app/api/pax-console/analyze/route";

async function call(body: unknown) {
  const res = await POST(new Request("http://x/api/pax-console/analyze", { method: "POST", body: JSON.stringify(body) }));
  return { status: res.status, body: await res.json() };
}

const aging = (o: Partial<Record<string, unknown>>) => ({
  txnId: "t", customerId: "c1", projectId: null, txnType: "Invoice", txnNumber: "INV-1", txnDate: "2026-10-01", dueDate: "2026-11-01",
  currency: "USD", openBalance: 100, daysPastDue: 44, bucket: "31-60", ...o,
});

beforeEach(() => {
  state.session = { orgId: "org-1", role: "company_admin", repId: null };
  state.scope = null;
  state.moduleOff = null; state.custom = null;
  state.rows = new Map();
  state.banks = [];
  state.aging = { detail: [] };
  state.rows.set(customers, [{ id: "c1", name: "Northwind Builders" }, { id: "c2", name: "Nile Traders" }]);
  state.rows.set(projects, [{ id: "p1", name: "Harbour Quay" }]);
  state.rows.set(invoices, [
    { id: "i1", stage: "Final Notice", escalatedTo: "Sara Malik", escalationType: "Final Account", dispute: null, promise: null, entryId: "e1" },
    { id: "i2", stage: null, escalatedTo: null, escalationType: null, dispute: "Wrong amount", promise: "2026-12-22", entryId: null },
  ]);
  state.aging = {
    detail: [
      aging({ txnId: "i1", customerId: "c1", txnNumber: "INV-1001", openBalance: 12500, daysPastDue: 95, bucket: "90+", projectId: "p1" }),
      aging({ txnId: "i2", customerId: "c2", txnNumber: "INV-1002", openBalance: 800.5, daysPastDue: 10, bucket: "1-30", currency: "EUR" }),
      aging({ txnId: "cm1", customerId: "c1", txnType: "Credit Memo", txnNumber: "CM-1", openBalance: -300, daysPastDue: 0, bucket: "Current" }),
      aging({ txnId: "z", customerId: "c2", txnNumber: "INV-ZERO", openBalance: 0 }),
    ],
  };
  state.rows.set(apBills, [
    { supplier: "Steelcraft Supplies", billNumber: "BILL-1", reference: "R1", billDate: "2026-10-01", dueDate: "2026-11-01", currency: "USD", total: 900, balance: 900, approval: "approved" },
    { supplier: "Halo Insurance", billNumber: "BILL-2", reference: "R2", billDate: "2026-12-01", dueDate: "2027-01-01", currency: "USD", total: 400, balance: 400, approval: "approved" },
    { supplier: "Halo Insurance", billNumber: "BILL-3", reference: "R3", billDate: "2026-09-01", dueDate: "2026-10-01", currency: "USD", total: 50, balance: 0, approval: "approved" },
  ]);
  state.rows.set(payments, [
    { id: "p-a", customerId: "c1", txnDate: "2026-12-14", total: 5000, unapplied: 0, currency: "USD", method: "Bank Transfer", ref: null, deposit: "Operating" },
    { id: "p-b", customerId: "c2", txnDate: "2026-12-10", total: 900, unapplied: 900, currency: "EUR", method: "Card", ref: "R", deposit: "Operating" },
  ]);
  state.banks = [{ name: "Operating account", code: "1000", type: "Bank", balance: "12000.50" }, { name: "Card", code: "2100", type: "Credit Card", balance: "-300" }];
});

describe("analyze route: refusals", () => {
  it("refuses unknown keys and an unknown dataset", async () => {
    expect(await call({ dataset: "receivables", surprise: 1 })).toMatchSnapshot();
    expect(await call({ dataset: "payroll" })).toMatchSnapshot();
    expect(await call(null)).toMatchSnapshot();
  });
  it("refuses a groupBy that does not belong to the dataset", async () => {
    expect(await call({ dataset: "receivables", groupBy: "supplier" })).toMatchSnapshot();
    expect(await call({ dataset: "payables", groupBy: "stage" })).toMatchSnapshot();
    expect(await call({ dataset: "payments", groupBy: "bucket" })).toMatchSnapshot();
  });
  it("refuses payables and bank to a collector", async () => {
    state.session = { orgId: "org-1", role: "rep", repId: "r1" };
    expect(await call({ dataset: "payables" })).toMatchSnapshot();
    expect(await call({ dataset: "bank" })).toMatchSnapshot();
  });
  it("passes the module gate's refusal through", async () => {
    state.moduleOff = "Payables is not enabled";
    expect(await call({ dataset: "payables" })).toMatchSnapshot();
    expect(await call({ dataset: "bank" })).toMatchSnapshot();
  });
  it("a custom role sees only the books it includes", async () => {
    const sees = async (modules: Record<string, string>) => { state.custom = { modules }; const out: string[] = []; for (const dataset of ["receivables", "payables", "bank"]) if (!/not part of your role/.test(JSON.stringify(await call({ dataset })))) out.push(dataset); return out; };
    expect(await sees({ customer_stock: "edit", manufacturing: "edit" })).toEqual([]); expect(await sees({ payables: "view" })).toEqual(["payables"]); expect(await sees({ receivables: "edit", accounting: "view" })).toEqual(["receivables", "bank"]);
  });
  it("refuses a bad payment range", async () => {
    expect(await call({ dataset: "payments", from: "2026-12-10", to: "2026-12-01" })).toMatchSnapshot();
    expect(await call({ dataset: "payments", from: "2024-01-01", to: "2026-12-01" })).toMatchSnapshot();
  });
});

describe("analyze route: answers", () => {
  it("receivables, grouped and filtered", async () => {
    expect(await call({ dataset: "receivables", asOf: "2026-12-15", groupBy: "stage", withRows: true })).toMatchSnapshot();
    expect(await call({ dataset: "receivables", asOf: "2026-12-15", groupBy: "customer", filters: { type: "Invoice", minDaysPastDue: 30 } })).toMatchSnapshot();
    expect(await call({ dataset: "receivables", asOf: "2026-12-15" })).toMatchSnapshot();
  });
  it("receivables narrowed to a collector's own book", async () => {
    state.session = { orgId: "org-1", role: "rep", repId: "r1" };
    state.scope = { invoiceIds: new Set(["i2"]), customerIds: new Set(["c2"]), projectIds: new Set() };
    expect(await call({ dataset: "receivables", asOf: "2026-12-15", groupBy: "customer", withRows: true })).toMatchSnapshot();
  });
  it("payables, aged and filtered", async () => {
    expect(await call({ dataset: "payables", asOf: "2026-12-15", groupBy: "supplier" })).toMatchSnapshot();
    expect(await call({ dataset: "payables", asOf: "2026-12-15", filters: { overdueOnly: true } })).toMatchSnapshot();
    expect(await call({ dataset: "payables", asOf: "2026-12-15", filters: { supplier: "halo" }, limit: 1 })).toMatchSnapshot();
  });
  it("bank balances", async () => {
    expect(await call({ dataset: "bank" })).toMatchSnapshot();
  });
  it("the age-band grid: customers down, bands across, totals, from the same rows as every other answer", async () => {
    const r = await call({ dataset: "receivables", asOf: "2026-12-15", groupBy: "customer", across: "age" });
    expect(r.status).toBe(200);
    const g = r.body.grid;
    expect(g.columns).toEqual(["Current", "1-30", "31-60", "61-90", "90+"]);
    const nw = g.rows.find((x: any) => x.key === "Northwind Builders");
    expect(nw.cells).toEqual({ "Current": -300, "1-30": 0, "31-60": 0, "61-90": 0, "90+": 12500 });
    expect(nw.total).toBe(12200);
    expect(g.rows.find((x: any) => x.key === "Nile Traders").cells["1-30"]).toBe(800.5);
    // A zero-balance document is not in the figures, and each currency has its own total row.
    expect(g.totals.map((t: any) => `${t.currency}:${t.total}`)).toEqual(["EUR:800.5", "USD:12200"]);
    expect(r.body.totals).toEqual([{ currency: "EUR", count: 1, amount: 800.5 }, { currency: "USD", count: 2, amount: 12200 }]);
    const custom = await call({ dataset: "receivables", asOf: "2026-12-15", groupBy: "customer", bands: [30, 60] });
    expect(custom.body.grid.columns).toEqual(["Current", "1-30", "31-60", "Over 60"]);
    expect(custom.body.grid.rows.find((x: any) => x.key === "Northwind Builders").cells["Over 60"]).toBe(12500);
  });
  it("the grid never widens a collector's own book", async () => {
    state.session = { orgId: "org-1", role: "rep", repId: "r1" };
    state.scope = { invoiceIds: new Set(["i2"]), customerIds: new Set(["c2"]), projectIds: new Set() };
    const r = await call({ dataset: "receivables", asOf: "2026-12-15", groupBy: "customer", across: "age" });
    expect(r.body.grid.rows.map((x: any) => x.key)).toEqual(["Nile Traders"]);
    expect(r.body.grid.totals.map((t: any) => t.total)).toEqual([800.5]);
  });
  it("across is refused for any other dataset, before anything is read", async () => {
    for (const dataset of ["payables", "payments", "bank"]) {
      const r = await call({ dataset, across: "age" });
      expect(r.status, dataset).toBe(400);
      expect(r.body.error).toMatch(/receivables only/);
    }
    state.session = { orgId: "org-1", role: "rep", repId: "r1" };
    expect((await call({ dataset: "payables", across: "age" })).status).toBe(400);
  });
  it("payments over a range, and a collector's own", async () => {
    expect(await call({ dataset: "payments", from: "2026-12-01", to: "2026-12-15", groupBy: "method" })).toMatchSnapshot();
    expect(await call({ dataset: "payments", from: "2026-12-01", to: "2026-12-15" })).toMatchSnapshot();
    state.session = { orgId: "org-1", role: "rep", repId: "r1" };
    state.scope = { invoiceIds: new Set(), customerIds: new Set(["c2"]), projectIds: new Set() };
    expect(await call({ dataset: "payments", from: "2026-12-01", to: "2026-12-15" })).toMatchSnapshot();
  });
});
