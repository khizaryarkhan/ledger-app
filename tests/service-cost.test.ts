import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { cleanUsage, computeServiceCost, resolveHours, totalCostPerUnit, MIN_RUN_HOURS } from "@/lib/dyeing/service-cost";
import { summarise, type LoadFact } from "@/lib/dyeing/reports";

const read = (p: string) => readFileSync(p, "utf8");

describe("resolveHours (which hours are costed)", () => {
  it("takes what was entered first, then the recorded run, then the machine's standard", () => {
    expect(resolveHours({ entered: 5, recorded: 4, standard: 6 })).toEqual({ hours: 5, basis: "entered" });
    expect(resolveHours({ entered: null, recorded: 4, standard: 6 })).toEqual({ hours: 4, basis: "recorded" });
    expect(resolveHours({ entered: null, recorded: null, standard: 6 })).toEqual({ hours: 6, basis: "standard" });
    expect(resolveHours({ entered: null, recorded: null, standard: null })).toEqual({ hours: 0, basis: "none" });
  });
  it("does not trust a run under a minute: a Start and Finish pressed in a row falls back to the standard", () => {
    expect(resolveHours({ entered: null, recorded: 0.005, standard: 6 })).toEqual({ hours: 6, basis: "standard" });
    expect(resolveHours({ entered: null, recorded: MIN_RUN_HOURS, standard: 6 }).basis).toBe("recorded");   // exactly a minute counts
  });
  it("a typed zero is not an entry", () => {
    expect(resolveHours({ entered: 0, recorded: 3, standard: null })).toEqual({ hours: 3, basis: "recorded" });
  });
});

describe("computeServiceCost", () => {
  const rates = new Map([["power", { unit: "kWh", rate: 0.2 }], ["steam", { unit: "tonne", rate: 30 }]]);
  it("is labour + overhead for the hours, plus each utility at its rate", () => {
    const c = computeServiceCost({ hours: 6, basis: "standard", labourRate: 8, overheadRate: 12, items: [{ kind: "power", qty: 150 }, { kind: "steam", qty: 2 }], rates });
    expect(c.labour).toBe(48);
    expect(c.overhead).toBe(72);
    expect(c.utilities.map(u => u.cost)).toEqual([30, 60]);
    expect(c.total).toBe(210);
    expect(c.unrated).toEqual([]);
  });
  it("costs a utility with no rate at nothing and says which, rather than hiding it", () => {
    const c = computeServiceCost({ hours: 1, basis: "entered", labourRate: 10, overheadRate: 0, items: [{ kind: "water", qty: 50 }], rates });
    expect(c.unrated).toEqual(["water"]);
    expect(c.utilities[0]).toMatchObject({ kind: "water", qty: 50, rate: 0, cost: 0 });
    expect(c.total).toBe(10);
  });
  it("a machine with no hours and no utilities costs nothing", () => {
    expect(computeServiceCost({ hours: 0, basis: "none", labourRate: 8, overheadRate: 12, items: [], rates }).total).toBe(0);
  });
  it("rounds money to four places, so a long decimal cannot drift", () => {
    const c = computeServiceCost({ hours: 0.3333333, basis: "entered", labourRate: 8.333333, overheadRate: 0, items: [], rates });
    expect(c.labour).toBe(2.7778);
  });
});

describe("cleanUsage (untrusted input)", () => {
  it("keeps hours and positive quantities, rounds them, and drops zeros", () => {
    expect(cleanUsage({ hours: "4.5", items: [{ kind: "power", qty: 120.1234567 }, { kind: "steam", qty: 0 }] })).toEqual({ usage: { hours: 4.5, items: [{ kind: "power", qty: 120.123457 }] } });
    expect(cleanUsage({})).toEqual({ usage: { hours: null, items: [] } });
    expect(cleanUsage({ hours: "", items: [] })).toEqual({ usage: { hours: null, items: [] } });
    expect(cleanUsage(null)).toEqual({ usage: { hours: null, items: [] } });
  });
  it("refuses what is malformed, in words", () => {
    const err = (x: unknown) => { const r = cleanUsage(x) as any; return "error" in r ? (r.error as string) : null; };
    expect(err({ hours: -1 })).toMatch(/Hours/);
    expect(err({ hours: "x" })).toMatch(/Hours/);
    expect(err({ hours: 9999 })).toMatch(/more than/);
    expect(err({ items: "no" })).toMatch(/list/);
    expect(err({ items: [{ kind: "gold", qty: 1 }] })).toMatch(/not a kind/);
    expect(err({ items: [{ kind: "power", qty: 1 }, { kind: "power", qty: 2 }] })).toMatch(/twice/);
    expect(err({ items: [{ kind: "power", qty: -3 }] })).toMatch(/number/);
    expect(err({ items: [{ kind: "power", qty: "lots" }] })).toMatch(/number/);
  });
});

describe("totalCostPerUnit and the report", () => {
  it("is ingredients plus cost to run over what came out, or null when nothing did", () => {
    expect(totalCostPerUnit(60, 40, 500)).toBe(0.2);
    expect(totalCostPerUnit(60, 40, 0)).toBeNull();
  });
  const L = (o: Partial<LoadFact>): LoadFact => ({ id: "x", workCentreId: "m", machine: "Winch", maxLoad: 500, uom: "kg", customerId: null, customerName: null, formulaCode: null, formulaLabel: null, rerunReason: null, inQty: 400, outQty: 380, hours: null, downtimeMinutes: 0, ...o });
  it("is measured over the loads whose cost to run is known, with the ingredients those loads used", () => {
    const [r] = summarise([
      L({ outQty: 400, ingredientCost: 60, serviceCost: 40 }),
      L({ outQty: 300, ingredientCost: 999, serviceCost: null }),      // not costed to run yet: left out of the total, so its ingredients are too
    ], "machine");
    expect(r.outQty).toBe(700);                  // all the output is still reported
    expect(r.serviceCost).toBe(40);
    expect(r.totalCostPerUnit).toBe(0.25);       // (60 + 40) over the 400 it is known for
  });
  it("is empty when no load has a cost to run", () => {
    const [r] = summarise([L({})], "machine");
    expect(r.serviceCost).toBe(0);
    expect(r.totalCostPerUnit).toBeNull();
  });
});

describe("cost to run is a costing record: nothing posts from it", () => {
  const server = read("lib/dyeing/service-cost-server.ts");
  it("imports no poster, journal or stock engine", () => {
    expect(server).not.toMatch(/postJournalEntry|postDocument|valuation|commitIssue|commitReceipt|journalEntries|journalLines|inventoryMovements/);
    expect(read("lib/dyeing/service-cost.ts")).not.toMatch(/@\/lib\/ledger|@\/db|valuation/);
  });
  it("setting a utility rate is for admins only, and the module is required", () => {
    const route = read("app/api/production/utility-rates/route.ts");
    const put = route.slice(route.indexOf("export async function PUT"));
    expect(put).toContain("isAdminRole(role)");
    expect(put).toContain('requireModule(orgId!, "manufacturing")');
  });
  it("recording usage and costing a load need inventory permission and the module", () => {
    const route = read("app/api/production/batches/[id]/service-cost/route.ts");
    const writes = route.slice(route.indexOf("export async function PUT"));
    expect(writes.match(/canPostInventoryTxn\(role\)/g)?.length).toBe(2);
    expect(writes.match(/requireModule\(orgId!, "manufacturing"\)/g)?.length).toBe(2);
  });
  it("finishing a load costs it afterwards and never fails because of it", () => {
    const route = read("app/api/production/batches/[id]/complete/route.ts");
    expect(route.indexOf("completeLoad(")).toBeLessThan(route.indexOf("costOnFinish("));
    const onFinish = server.slice(server.indexOf("export async function costOnFinish"));
    expect(onFinish).toContain("catch");
    expect(onFinish).not.toMatch(/throw /);
  });
  it("only a finished load is costed, and a cancelled one takes no usage", () => {
    expect(server).toContain('b.status !== "Done"');
    expect(server).toContain('b.status === "Cancelled"');
  });
});
