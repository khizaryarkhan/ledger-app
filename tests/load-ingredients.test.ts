import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { cleanWeighing, consumeBlocker, costPerUnitOut, ingredientEntryLines, quantityToUse, suggestPicks, usageFromSnapshot, varianceOf } from "@/lib/dyeing/consumption";
import { summarise, type LoadFact } from "@/lib/dyeing/reports";

const read = (p: string) => readFileSync(p, "utf8");

describe("usageFromSnapshot (what a finished load uses up)", () => {
  it("is the frozen quantities, one row per item", () => {
    const u = usageFromSnapshot({ lines: [
      { itemId: "dye", itemName: "Reactive Blue", qty: 12, baseUom: "kg" },
      { itemId: "salt", itemName: "Glauber salt", qty: 192, baseUom: "kg" },
      { itemId: "dye", itemName: "Reactive Blue", qty: 3, baseUom: "kg" },   // the same dye in a second step is one issue
    ] });
    expect(u).toEqual([
      { itemId: "dye", itemName: "Reactive Blue", qty: 15, baseUom: "kg" },
      { itemId: "salt", itemName: "Glauber salt", qty: 192, baseUom: "kg" },
    ]);
  });
  it("drops lines with nothing to use and tolerates a missing snapshot", () => {
    expect(usageFromSnapshot({ lines: [{ itemId: "a", qty: 0 }, { itemId: "b", qty: -1 }, { qty: 5 }] })).toEqual([]);
    expect(usageFromSnapshot(null)).toEqual([]);
    expect(usageFromSnapshot(undefined)).toEqual([]);
  });
});

describe("consumeBlocker", () => {
  const ok = { status: "Done", consumedAt: null, formulaId: "f", usageCount: 2 };
  it("lets a finished load with a formula and quantities through", () => expect(consumeBlocker(ok)).toBeNull());
  it("refuses a second use of the same stock, whatever else is true", () => {
    expect(consumeBlocker({ ...ok, consumedAt: new Date() })).toMatch(/already been used up/);
    expect(consumeBlocker({ ...ok, consumedAt: new Date(), status: "Running" })).toMatch(/already been used up/);
  });
  it("needs a formula, a finished load and something to use", () => {
    expect(consumeBlocker({ ...ok, formulaId: null })).toMatch(/no formula/);
    expect(consumeBlocker({ ...ok, status: "Running" })).toMatch(/Finish the batch first/);
    expect(consumeBlocker({ ...ok, status: "Planned" })).toMatch(/Finish the batch first/);
    expect(consumeBlocker({ ...ok, usageCount: 0 })).toMatch(/no ingredient quantities/);
  });
});

describe("ingredientEntryLines (the cost entry)", () => {
  const rows = [
    { itemName: "Reactive Blue", cost: 20, costAccountId: "cos", stockAccountId: "stk" },
    { itemName: "Glauber salt", cost: 15.004, costAccountId: "cos", stockAccountId: "stk" },
  ];
  it("debits cost and credits stock by the same amounts, so the entry balances", () => {
    const l = ingredientEntryLines(rows, "PB-00005");
    const dr = l.reduce((s, x) => s + (x.debit ?? 0), 0), cr = l.reduce((s, x) => s + (x.credit ?? 0), 0);
    expect(dr).toBe(35);
    expect(cr).toBe(35);
    expect(l.filter(x => x.debit).every(x => x.accountId === "cos")).toBe(true);
    expect(l.filter(x => x.credit).every(x => x.accountId === "stk")).toBe(true);
    expect(l[0].description).toBe("PB-00005 ingredients: Reactive Blue");
  });
  it("posts nothing for an item whose cost rounds to nothing", () => {
    expect(ingredientEntryLines([{ itemName: "Sample", cost: 0.004, costAccountId: "c", stockAccountId: "s" }], null)).toEqual([]);
    expect(ingredientEntryLines([{ itemName: "Free", cost: 0, costAccountId: "c", stockAccountId: "s" }], null)).toEqual([]);
  });
});

describe("cost per unit out", () => {
  it("is cost over what came out, or null when nothing did", () => {
    expect(costPerUnitOut(35, 350)).toBe(0.1);
    expect(costPerUnitOut(35, 0)).toBeNull();
  });
  const L = (o: Partial<LoadFact>): LoadFact => ({ id: "x", workCentreId: "m", machine: "Winch", maxLoad: 500, uom: "kg", customerId: null, customerName: null, formulaCode: null, formulaLabel: null, rerunReason: null, inQty: 400, outQty: 380, hours: null, downtimeMinutes: 0, ...o });
  it("is measured over the loads whose cost is known, so a load with no formula does not dilute it", () => {
    const [r] = summarise([L({ outQty: 400, ingredientCost: 40 }), L({ outQty: 300, ingredientCost: null })], "machine");
    expect(r.outQty).toBe(700);                 // all the output is still reported
    expect(r.ingredientCost).toBe(40);
    expect(r.costPerUnit).toBe(0.1);            // 40 over the 400 it is known for, not 40 over 700
  });
  it("is empty when no load has a cost", () => {
    const [r] = summarise([L({})], "machine");
    expect(r.ingredientCost).toBe(0);
    expect(r.costPerUnit).toBeNull();
  });
});

describe("suggestPicks (lots for a quantity)", () => {
  const lot = (lotId: string, available: number, expiryDate: string | null, receivedDate: string | null = "2026-01-01") => ({ lotId, available, expiryDate, receivedDate });
  it("takes the earliest expiry first, a lot with no expiry last", () => {
    const r = suggestPicks(10, [lot("none", 50, null), lot("late", 50, "2027-06-01"), lot("early", 4, "2026-12-01")]);
    expect(r.picks).toEqual([{ lotId: "early", qty: 4 }, { lotId: "late", qty: 6 }]);
    expect(r.short).toBe(0);
  });
  it("breaks a tie by oldest received, then by id, so the same stock always suggests the same lots", () => {
    const a = suggestPicks(5, [lot("b", 9, "2027-01-01", "2026-03-01"), lot("a", 9, "2027-01-01", "2026-03-01"), lot("old", 9, "2027-01-01", "2026-01-01")]);
    expect(a.picks).toEqual([{ lotId: "old", qty: 5 }]);
    const b = suggestPicks(5, [lot("b", 9, "2027-01-01"), lot("a", 9, "2027-01-01")]);
    expect(b.picks).toEqual([{ lotId: "a", qty: 5 }]);
  });
  it("reports what no lot could cover and skips empty lots", () => {
    const r = suggestPicks(10, [lot("x", 0, "2026-01-01"), lot("y", 3, "2026-02-01")]);
    expect(r.picks).toEqual([{ lotId: "y", qty: 3 }]);
    expect(r.short).toBe(7);
  });
});

describe("varianceOf and quantityToUse", () => {
  it("measures the weighed quantity against the plan and warns past 10 %", () => {
    expect(varianceOf(100, 95)).toEqual({ delta: -5, pct: -5, warn: false });
    expect(varianceOf(100, 112)).toEqual({ delta: 12, pct: 12, warn: true });
    expect(varianceOf(100, 90).warn).toBe(false);       // exactly 10 % is not over it
    expect(varianceOf(0, 5)).toEqual({ delta: 5, pct: null, warn: false });   // a plan of nothing has no percentage to be off by
  });
  it("uses what was weighed when it was, else the plan", () => {
    expect(quantityToUse(4, { itemId: "a", picks: [{ lotId: "l1", qty: 1.5 }, { lotId: "l2", qty: 2 }] })).toBe(3.5);
    expect(quantityToUse(4, undefined)).toBe(4);
    expect(quantityToUse(4, { itemId: "a", picks: [] })).toBe(4);
  });
});

describe("cleanWeighing (untrusted input)", () => {
  it("keeps one entry per item and drops zero quantities and empty items", () => {
    const r = cleanWeighing([{ itemId: "a", picks: [{ lotId: "l1", qty: 2.1234567 }, { lotId: "l2", qty: 0 }] }, { itemId: "b", picks: [{ lotId: "l3", qty: 0 }] }]);
    expect(r).toEqual({ lines: [{ itemId: "a", picks: [{ lotId: "l1", qty: 2.123457 }] }] });
    expect(cleanWeighing([])).toEqual({ lines: [] });
  });
  it("refuses what is malformed, in words", () => {
    const err = (x: unknown) => ("error" in (cleanWeighing(x) as any) ? (cleanWeighing(x) as any).error as string : null);
    expect(err("nope")).toMatch(/list/);
    expect(err([{ picks: [] }])).toMatch(/item/);
    expect(err([{ itemId: "a", picks: [] }, { itemId: "a", picks: [] }])).toMatch(/twice/);
    expect(err([{ itemId: "a", picks: [{ lotId: "l", qty: 1 }, { lotId: "l", qty: 2 }] }])).toMatch(/twice/);
    expect(err([{ itemId: "a", picks: [{ lotId: "l", qty: -1 }] }])).toMatch(/number/);
    expect(err([{ itemId: "a", picks: [{ lotId: "l", qty: "x" }] }])).toMatch(/number/);
    expect(err([{ itemId: "a" }])).toMatch(/lots/);
    expect(err(Array.from({ length: 61 }, (_, i) => ({ itemId: `i${i}`, picks: [] })))).toMatch(/too many/);
  });
});

describe("weighing is validated against real lots", () => {
  const server = readFileSync("lib/accounting/load-ingredients.ts", "utf8");
  const save = server.slice(server.indexOf("export async function saveWeighing"), server.indexOf("export async function consumeOnFinish"));
  it("refuses a customer's lot, another item's lot, a used-up lot and more than a lot has free", () => {
    for (const phrase of ["belongs to a customer", "is not a lot of that item", "is used up", "has only"]) expect(save).toContain(phrase);
    expect(save).toContain("allocatedByLot");
  });
  it("cannot change after the ingredients are used up, and the write itself is guarded the same way", () => {
    expect(save).toContain("already been used up");
    expect(save).toContain("isNull(processBatches.consumedAt)");
  });
  it("using it up takes exactly the weighed lots, and says so when they no longer hold it", () => {
    const fn = server.slice(server.indexOf("export async function consumeLoadIngredients"), server.indexOf("export async function saveWeighing"));
    // The weighed lots, exactly; a top-up at the bath is added on top of them.
    expect(fn).toContain(": w.picks;");
    expect(fn).toContain("exactPicks: picks");
    expect(fn).toContain("no longer in the lots");
  });
  it("the weighing route needs the Manufacturing module and inventory permission", () => {
    const route = readFileSync("app/api/production/batches/[id]/ingredients/route.ts", "utf8");
    const put = route.slice(route.indexOf("export async function PUT"), route.indexOf("export async function POST"));
    expect(put).toContain('requireModule(orgId!, "manufacturing")');
    // canWorkFloor = inventory permission, or the floor login the station exists for.
    expect(put).toContain("canWorkFloor(role)");
  });
});

describe("using up ingredients is safe by construction", () => {
  const server = read("lib/accounting/load-ingredients.ts");
  const fn = server.slice(server.indexOf("export async function consumeLoadIngredients"), server.indexOf("export async function consumeOnFinish"));
  it("plans first, claims in one statement, then posts, then issues", () => {
    const iPlan = fn.indexOf("planIssue("), iClaim = fn.indexOf("isNull(processBatches.consumedAt)"), iPost = fn.indexOf("postJournalEntry("), iCommit = fn.indexOf("commitIssue(");
    expect(iPlan).toBeGreaterThan(-1);
    expect(iPlan).toBeLessThan(iClaim);
    expect(iClaim).toBeLessThan(iPost);
    expect(iPost).toBeLessThan(iCommit);
  });
  it("issues from OUR OWN stock only: it never names an owner, so a customer's lots are not offered", () => {
    expect(server).not.toMatch(/forOwnerId/);
    expect(fn).toContain("planIssue(orgId, item!, u.qty)");   // the plain own-stock call, no options
  });
  it("a failure after the entry is posted puts the stock back, removes the entry and frees the claim", () => {
    expect(fn).toContain("reverseInventoryByEntry");
    expect(fn).toContain("deleteEntry");
    expect(fn.match(/release\(\)/g)?.length).toBeGreaterThanOrEqual(2);
  });
  it("finishing a load never fails because of its ingredients", () => {
    const onFinish = server.slice(server.indexOf("export async function consumeOnFinish"));
    expect(onFinish).toContain("catch");
    expect(onFinish).not.toMatch(/throw /);
    const route = read("app/api/production/batches/[id]/complete/route.ts");
    expect(route.indexOf("completeLoad(")).toBeLessThan(route.indexOf("consumeOnFinish("));
  });
  it("the pure rules import no ledger, poster or database (lib/dyeing may not)", () => {
    const pure = read("lib/dyeing/consumption.ts");
    expect(pure).not.toMatch(/@\/lib\/ledger|@\/db|documents|valuation/);
  });
  it("the use-up route needs the Manufacturing module and inventory permission", () => {
    const route = read("app/api/production/batches/[id]/ingredients/route.ts");
    expect(route).toContain('requireModule(orgId!, "manufacturing")');
    expect(route).toContain("canPostInventoryTxn(role)");
  });
});
