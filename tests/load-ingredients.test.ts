import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { consumeBlocker, costPerUnitOut, ingredientEntryLines, usageFromSnapshot } from "@/lib/dyeing/consumption";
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
    expect(consumeBlocker({ ...ok, status: "Running" })).toMatch(/Finish the load first/);
    expect(consumeBlocker({ ...ok, status: "Planned" })).toMatch(/Finish the load first/);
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
