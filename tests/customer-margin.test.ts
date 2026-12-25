import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { billedFraction, jobOutput, summariseMargin, totalMargin, type MarginLoad } from "@/lib/dyeing/margin";

let n = 0;
const L = (o: Partial<MarginLoad> = {}): MarginLoad => ({
  loadId: `l${++n}`, customerId: "c1", outQty: 100, ingredientCost: 200, serviceCost: 100, revenue: 600, rootOutQty: 100, rootInvoicedOut: 100, ...o,
});

describe("billedFraction", () => {
  it("is the share of output invoiced, held between 0 and 1", () => {
    expect(billedFraction(100, 25)).toBe(0.25);
    expect(billedFraction(100, 100)).toBe(1);
    expect(billedFraction(100, 150)).toBe(1);
    expect(billedFraction(0, 10)).toBe(0);
    expect(billedFraction(100, -5)).toBe(0);
  });
});

describe("jobOutput", () => {
  it("swaps what each finished re-run took for what it put out", () => {
    expect(jobOutput(480, [])).toBe(480);
    expect(jobOutput(480, [{ took: 100, out: 98 }])).toBe(478);
    expect(jobOutput(480, [{ took: 480, out: 470 }, { took: 70, out: 65 }])).toBe(465);
    expect(jobOutput(480, [{ took: 100, out: null }])).toBe(480);      // still in the machine
  });
});

describe("summariseMargin", () => {
  it("is revenue less the cost of a fully billed load", () => {
    const [r] = summariseMargin([L()]);
    expect(r).toMatchObject({ revenue: 600, cost: 300, margin: 300, marginPct: 50, unbilledCost: 0, uncostedLoads: 0 });
  });

  it("recognises cost only in proportion to what has been invoiced", () => {
    const [r] = summariseMargin([L({ revenue: 150, rootInvoicedOut: 25 })]);
    expect(r.cost).toBe(75);               // 300 x 25 %
    expect(r.unbilledCost).toBe(225);      // the rest is work not yet billed, not a loss
    expect(r.margin).toBe(75);
  });

  it("puts a load never invoiced wholly in unbilled cost, with no revenue", () => {
    const [r] = summariseMargin([L({ revenue: 0, rootInvoicedOut: 0 })]);
    expect(r).toMatchObject({ revenue: 0, cost: 0, unbilledCost: 300, margin: 0, marginPct: null });
  });

  it("a job done twice carries both costs against what was billed once", () => {
    const first = L({ revenue: 600 });
    const rerun = L({ revenue: 0, outQty: 90, ingredientCost: 80, serviceCost: 40 });       // the job is fully billed, so both costs count
    const [r] = summariseMargin([first, rerun]);
    expect(r.revenue).toBe(600);
    expect(r.cost).toBe(420);              // 300 + 120
    expect(r.margin).toBe(180);
  });

  it("takes loss credits off revenue before working out the percentage", () => {
    const [r] = summariseMargin([L()], new Map([["c1", 100]]));
    expect(r).toMatchObject({ credits: 100, margin: 200, marginPct: 40 });     // (600 - 100 - 300) / 500
  });

  it("names loads with no recorded cost instead of treating them as free silently", () => {
    const [r] = summariseMargin([L({ ingredientCost: null, serviceCost: null })]);
    expect(r.uncostedLoads).toBe(1);
    expect(r.cost).toBe(0);
  });

  it("counts a load with only one half costed as costed", () => {
    const [r] = summariseMargin([L({ ingredientCost: null, serviceCost: 100 })]);
    expect(r.uncostedLoads).toBe(0);
    expect(r.cost).toBe(100);
  });

  it("keeps customers apart, largest revenue first, and shows a customer who has only a credit", () => {
    const rows = summariseMargin([L({ customerId: "a", revenue: 100 }), L({ customerId: "b", revenue: 900 })], new Map([["z", 50]]));
    expect(rows.map(r => r.customerId)).toEqual(["b", "a", "z"]);
    expect(rows[2]).toMatchObject({ loads: 0, revenue: 0, credits: 50, margin: -50, marginPct: null });
  });

  it("gives no percentage when nothing was invoiced", () => {
    expect(summariseMargin([L({ revenue: 0, rootInvoicedOut: 0 })])[0].marginPct).toBeNull();
  });
});

describe("totalMargin", () => {
  it("adds the customers and works out the margin from the totals, not an average of percentages", () => {
    const rows = summariseMargin([L({ customerId: "a", revenue: 1000 }), L({ customerId: "b", revenue: 200 })]);
    const t = totalMargin(rows);
    expect(t).toMatchObject({ loads: 2, revenue: 1200, cost: 600, margin: 600, marginPct: 50 });
  });
});

describe("source guards", () => {
  const server = readFileSync("lib/dyeing/margin-server.ts", "utf8");
  const route = readFileSync("app/api/production/margin/route.ts", "utf8");
  const pure = readFileSync("lib/dyeing/margin.ts", "utf8");

  it("the server half only reads: no insert, update or delete, and it never touches the ledger", () => {
    expect(server).not.toMatch(/\.(insert|update|delete)\(/);
    expect(server).not.toMatch(/lib\/accounting|postDocument|postJournalEntry/);
  });
  it("the rules import nothing that touches a database", () => {
    expect(pure).not.toMatch(/from "@\/db|drizzle/);
  });
  it("the route is admin-only, module-gated and never cached", () => {
    expect(route).toMatch(/isAdminRole\(role\)/);
    expect(route).toMatch(/requireModule\(orgId!, "customer_stock"\)/);
    expect(route).toMatch(/fetchCache = "force-no-store"/);
  });
  it("revenue comes from the delivery-invoice links and credits from the loss-claim credit links", () => {
    expect(server).toMatch(/DELIVERY_INVOICE_RELATION/);
    expect(server).toMatch(/LOSS_CLAIM_CREDIT_RELATION/);
  });
});
