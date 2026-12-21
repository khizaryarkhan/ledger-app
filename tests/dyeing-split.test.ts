import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { suggestSplit, checkLoads, fillLoadsFromLots, loadFactor, machineIsFull } from "@/lib/dyeing/split";
import { capacityFrom } from "@/lib/inventory/work-centres";

const sum = (a: number[]) => Math.round(a.reduce((s, x) => s + x, 0) * 1e6) / 1e6;

describe("suggestSplit", () => {
  it("turns 2,000 into four loads of 500 on a 500 machine", () => {
    const r = suggestSplit(2000, { max: 500, min: null });
    expect(r.loads).toEqual([500, 500, 500, 500]);
    expect(r.warnings).toEqual([]);
  });

  it("uses the fewest loads, then makes them even rather than leaving a sliver", () => {
    const r = suggestSplit(1100, { max: 500, min: null });
    expect(r.loads.length).toBe(3);                       // not 500 + 500 + 100
    expect(Math.max(...r.loads) - Math.min(...r.loads)).toBeLessThan(0.000002);
    expect(Math.max(...r.loads)).toBeLessThanOrEqual(500);
  });

  it("always adds up to the total exactly, including awkward divisions", () => {
    for (const [t, m] of [[100, 3], [1000, 7], [0.000007, 1], [123.456789, 50], [2500, 499.5]] as const) {
      const r = suggestSplit(t, { max: m, min: null });
      expect(sum(r.loads), `${t} / ${m}`).toBe(Math.round(t * 1e6) / 1e6);
      for (const q of r.loads) expect(q).toBeLessThanOrEqual(m + 1e-6);
    }
  });

  it("a lot that fits is one load", () => {
    expect(suggestSplit(300, { max: 500, min: 100 }).loads).toEqual([300]);
  });

  it("no limit means one load", () => {
    expect(suggestSplit(9999, { max: null, min: null }).loads).toEqual([9999]);
    expect(suggestSplit(9999, { max: 0, min: 0 }).loads).toEqual([9999]);
  });

  it("a total below the smallest load is returned with a warning, never dropped", () => {
    const r = suggestSplit(40, { max: 500, min: 100 });
    expect(r.loads).toEqual([40]);
    expect(r.warnings.length).toBe(1);
    expect(r.warnings[0]).toMatch(/below this machine's smallest batch/);
  });

  it("warns when even loads still fall under the minimum", () => {
    const r = suggestSplit(600, { max: 500, min: 400 });   // 2 x 300
    expect(r.loads).toEqual([300, 300]);
    expect(r.warnings[0]).toMatch(/2 of the 2 batches/);
  });

  it("refuses a machine whose smallest load is above its largest", () => {
    const r = suggestSplit(1000, { max: 100, min: 500 });
    expect(r.loads).toEqual([]);
    expect(r.warnings[0]).toMatch(/Fix the machine/);
  });

  it("nothing to split gives no loads", () => {
    expect(suggestSplit(0, { max: 500, min: null }).loads).toEqual([]);
    expect(suggestSplit(-5, { max: 500, min: null }).loads).toEqual([]);
  });
});

describe("checkLoads", () => {
  const lim = { max: 500, min: 100 };
  it("accepts loads that match the total and the machine", () => {
    expect(checkLoads(1000, [{ qty: 500, limits: lim }, { qty: 500, limits: lim }])).toEqual({ errors: [], warnings: [] });
  });
  it("refuses a load over the machine's largest", () => {
    const r = checkLoads(1000, [{ qty: 600, limits: lim }, { qty: 400, limits: lim }]);
    expect(r.errors.some(e => /over this machine's largest batch of 500/.test(e))).toBe(true);
  });
  it("refuses loads that do not add up to the lot, in either direction", () => {
    expect(checkLoads(1000, [{ qty: 500, limits: lim }, { qty: 400, limits: lim }]).errors.join()).toMatch(/add up to 900 but 1000/);
    expect(checkLoads(1000, [{ qty: 500, limits: lim }, { qty: 600, limits: lim }]).errors.length).toBeGreaterThan(0);
  });
  it("a short load is a warning, not an error", () => {
    const r = checkLoads(450, [{ qty: 400, limits: lim }, { qty: 50, limits: lim }]);
    expect(r.errors).toEqual([]);
    expect(r.warnings.length).toBe(1);
  });
  it("refuses a zero or negative load and an empty plan", () => {
    expect(checkLoads(100, [{ qty: 0, limits: lim }, { qty: 100, limits: lim }]).errors.length).toBeGreaterThan(0);
    expect(checkLoads(100, []).errors).toEqual(["Add at least one batch."]);
  });
  it("tolerates rounding at the 6th decimal only", () => {
    expect(checkLoads(100, [{ qty: 33.333333, limits: lim }, { qty: 33.333333, limits: lim }, { qty: 33.333334, limits: lim }]).errors).toEqual([]);
    expect(checkLoads(100, [{ qty: 99.99, limits: lim }]).errors.length).toBe(1);
  });
});

describe("fillLoadsFromLots", () => {
  it("a load takes pieces of several lots and a lot feeds several loads", () => {
    const r = fillLoadsFromLots([500, 500], [{ lotId: "A", free: 300 }, { lotId: "B", free: 400 }, { lotId: "C", free: 300 }])!;
    expect(r[0]).toEqual([{ lotId: "A", qty: 300 }, { lotId: "B", qty: 200 }]);
    expect(r[1]).toEqual([{ lotId: "B", qty: 200 }, { lotId: "C", qty: 300 }]);
  });
  it("every lot's quantity is used exactly once, never more than it has", () => {
    const lots = [{ lotId: "A", free: 120.5 }, { lotId: "B", free: 79.5 }];
    const r = fillLoadsFromLots([100, 100], lots)!;
    const used: Record<string, number> = {};
    for (const l of r) for (const s of l) used[s.lotId] = Math.round(((used[s.lotId] ?? 0) + s.qty) * 1e6) / 1e6;
    expect(used).toEqual({ A: 120.5, B: 79.5 });
  });
  it("returns null when the lots cannot cover the loads", () => {
    expect(fillLoadsFromLots([500, 500], [{ lotId: "A", free: 900 }])).toBeNull();
  });
  it("skips an empty lot", () => {
    expect(fillLoadsFromLots([10], [{ lotId: "A", free: 0 }, { lotId: "B", free: 10 }])).toEqual([[{ lotId: "B", qty: 10 }]]);
  });
});

describe("capacityFrom (a machine's optional capacity)", () => {
  it("returns only the fields the body names, so an edit that omits them leaves them alone", () => {
    expect(capacityFrom({ name: "x" })).toEqual({ fields: {} });
    expect(capacityFrom({ maxLoad: 500 })).toEqual({ fields: { maxLoad: "500" } });
  });
  it("empty clears a field", () => {
    expect(capacityFrom({ maxLoad: "", minLoad: null, kind: "  " })).toEqual({ fields: { maxLoad: null, minLoad: null, kind: null } });
  });
  it("refuses zero, negative and non-numeric capacities rather than storing them", () => {
    for (const bad of [0, -5, "abc", 1e13]) expect("error" in capacityFrom({ maxLoad: bad }), String(bad)).toBe(true);
    expect("error" in capacityFrom({ cycleHours: 0 })).toBe(true);
  });
  it("refuses a smallest load above the largest", () => {
    expect(capacityFrom({ maxLoad: 100, minLoad: 500 })).toEqual({ error: "The smallest batch cannot be larger than the largest batch." });
    expect("error" in capacityFrom({ maxLoad: 500, minLoad: 100 })).toBe(false);
  });
  it("identical machines must be a whole number from 1 to 99", () => {
    expect(capacityFrom({ parallelUnits: "2" })).toEqual({ fields: { parallelUnits: 2 } });
    for (const bad of [0, 1.5, 100, "x"]) expect("error" in capacityFrom({ parallelUnits: bad }), String(bad)).toBe(true);
  });
  it("trims and bounds text labels", () => {
    const r = capacityFrom({ kind: "  winch  ", loadUom: "x".repeat(40) });
    expect("fields" in r && r.fields.kind).toBe("winch");
    expect("fields" in r && r.fields.loadUom?.length).toBe(16);
  });
});

describe("machine loads never move stock or post, and respect each other", () => {
  const server = readFileSync("lib/dyeing/batches-server.ts", "utf8");
  it("planning imports no ledger, posting or stock-moving code", () => {
    expect(server).not.toMatch(/postJournalEntry|postDocument|commitReceipt|commitIssue|planIssue|takeQty|placeQty|inventoryMovements/);
  });
  it("a load holds its quantity until it is cancelled, including once it is done", () => {
    const has = (s: string) => /const ACTIVE = \["Planned", "Running", "Done"\]/.test(s);
    expect(has(server)).toBe(true);
    expect(has(server.replace(', "Done"]', "]"))).toBe(false);   // control
  });
  it("the one 'held' function counts planned loads, so issue planning, MO allocation, counts and re-lots all respect them", () => {
    const val = readFileSync("lib/inventory/valuation.ts", "utf8");
    const fn = val.slice(val.indexOf("export async function allocatedByLot"), val.indexOf("export async function planIssue"));
    expect(fn).toContain("processBatchLots");
    expect(fn.replace(/processBatchLots/g, "x")).not.toContain("processBatchLots");   // control
    // and a re-lot reads that function rather than adding planned quantity a second time
    expect(readFileSync("lib/dyeing/owned-stock-server.ts", "utf8")).not.toContain("plannedByLot");
  });
  it("a planned date is a real day, validated from its parts", () => {
    expect(server).toContain("function isDay");
    expect(server).not.toMatch(/new Date\(.*plannedStart/);
  });
  it("a work centre with loads cannot be deleted", () => {
    expect(readFileSync("app/api/production/work-centres/[id]/route.ts", "utf8")).toContain("processBatches");
  });
});

describe("a machine never runs more loads than it has units", () => {
  it("one machine with one load running is full; a second unit is free", () => {
    expect(machineIsFull(1, 1)).toBe(true);
    expect(machineIsFull(0, 1)).toBe(false);
    expect(machineIsFull(1, 2)).toBe(false);
    expect(machineIsFull(2, 2)).toBe(true);
  });
  it("a missing or nonsense unit count is treated as one machine, never as unlimited", () => {
    for (const u of [null, undefined, 0, -3, NaN]) expect(machineIsFull(1, u as any)).toBe(true);
  });
  it("starting a load checks the machine before the claim and again after it", () => {
    const server = readFileSync("lib/dyeing/batches-server.ts", "utf8");
    const fn = server.slice(server.indexOf("export async function setLoadStatus"), server.indexOf("async function machineRun"));
    expect(fn.match(/machineRun\(/g)?.length).toBe(2);
    expect(fn.replace(/machineIsFull/g, "x")).not.toContain("machineIsFull");   // control: the rule is what refuses
    expect(fn).toContain('status: "Planned", startedAt: null');
  });
});

describe("loadFactor", () => {
  it("is quantity over the largest load", () => {
    expect(loadFactor(400, 500)).toBe(0.8);
    expect(loadFactor(500, 500)).toBe(1);
  });
  it("is null for a machine with no limit", () => {
    expect(loadFactor(400, null)).toBeNull();
    expect(loadFactor(400, 0)).toBeNull();
  });
});
