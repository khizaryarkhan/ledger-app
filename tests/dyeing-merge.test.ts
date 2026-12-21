import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { join } from "path";
import { earliestDay, mergeError, mergeResult, type MergeLot } from "@/lib/dyeing/merge";
import { assignSources, planByMode, suggestFill } from "@/lib/dyeing/split";

const lot = (p: Partial<MergeLot> & { lotId: string; take: number }): MergeLot => ({
  itemId: "item-1", remaining: 1000, allocated: 0, unitCost: 0, ownerPartyId: null, status: "Open", ...p,
});
const ok = { date: "2026-12-21" };

describe("mergeResult — weighted average cost, earliest expiry", () => {
  it("costs the new lot at the weighted average of what is taken", () => {
    const r = mergeResult([lot({ lotId: "a", take: 100, unitCost: 2 }), lot({ lotId: "b", take: 300, unitCost: 4 })]);
    expect(r.qty).toBe(400);
    expect(r.unitCost).toBe(3.5);            // (100*2 + 300*4) / 400
    expect(r.value).toBe(1400);              // value is conserved: 400 * 3.5
  });

  it("weights by the quantity TAKEN, not by what the lot holds", () => {
    const r = mergeResult([lot({ lotId: "a", remaining: 5000, take: 10, unitCost: 10 }), lot({ lotId: "b", remaining: 20, take: 10, unitCost: 20 })]);
    expect(r.unitCost).toBe(15);
  });

  it("takes the EARLIEST expiry, best-before, production and received date", () => {
    const r = mergeResult([
      lot({ lotId: "a", take: 1, expiryDate: "2027-03-01", receivedDate: "2026-02-01", bestBeforeDate: "2027-02-01", productionDate: "2026-01-10" }),
      lot({ lotId: "b", take: 1, expiryDate: "2027-01-15", receivedDate: "2026-01-05", bestBeforeDate: null, productionDate: "2026-01-02" }),
    ]);
    expect(r.expiryDate).toBe("2027-01-15");
    expect(r.receivedDate).toBe("2026-01-05");   // the merged lot keeps the age of its oldest part
    expect(r.bestBeforeDate).toBe("2027-02-01");
    expect(r.productionDate).toBe("2026-01-02");
  });

  it("has no expiry when no source has one", () => {
    expect(mergeResult([lot({ lotId: "a", take: 1 }), lot({ lotId: "b", take: 1 })]).expiryDate).toBeNull();
    expect(earliestDay([null, "", undefined, "not a date"])).toBeNull();
  });

  it("customer-owned goods (cost 0) merge at cost 0", () => {
    const r = mergeResult([lot({ lotId: "a", take: 50, ownerPartyId: "c1" }), lot({ lotId: "b", take: 70, ownerPartyId: "c1" })]);
    expect(r.unitCost).toBe(0);
    expect(r.value).toBe(0);
  });

  it("keeps a supplier, batch or descriptor only when every source agrees", () => {
    const same = mergeResult([lot({ lotId: "a", take: 1, supplierId: "s1", supplierBatchNo: "B7", descriptor: "grey" }), lot({ lotId: "b", take: 1, supplierId: "s1", supplierBatchNo: "B7", descriptor: "grey" })]);
    expect([same.supplierId, same.supplierBatchNo, same.descriptor]).toEqual(["s1", "B7", "grey"]);
    const differ = mergeResult([lot({ lotId: "a", take: 1, supplierId: "s1", supplierBatchNo: "B7" }), lot({ lotId: "b", take: 1, supplierId: "s2", supplierBatchNo: "B8" })]);
    expect([differ.supplierId, differ.supplierBatchNo]).toEqual([null, null]);
  });
});

describe("mergeError", () => {
  const a = lot({ lotId: "a", take: 10 }), b = lot({ lotId: "b", take: 10 });

  it("accepts two lots of one item and one owner", () => { expect(mergeError([a, b], ok)).toBeNull(); });
  it("needs a real date", () => { expect(mergeError([a, b], { date: "21/12/2026" })).toMatch(/date/i); });
  it("needs at least two lots", () => { expect(mergeError([a], ok)).toMatch(/at least two/i); });
  it("refuses the same lot twice", () => { expect(mergeError([a, lot({ lotId: "a", take: 5 })], ok)).toMatch(/twice/i); });
  it("refuses different items", () => { expect(mergeError([a, lot({ lotId: "b", take: 1, itemId: "item-2" })], ok)).toMatch(/different items/i); });

  it("never mixes our own stock with a customer's, or two customers'", () => {
    expect(mergeError([a, lot({ lotId: "b", take: 1, ownerPartyId: "c1" })], ok)).toMatch(/owners/i);
    expect(mergeError([lot({ lotId: "a", take: 1, ownerPartyId: "c1" }), lot({ lotId: "b", take: 1, ownerPartyId: "c2" })], ok)).toMatch(/owners/i);
    expect(mergeError([lot({ lotId: "a", take: 1, ownerPartyId: "c1" }), lot({ lotId: "b", take: 1, ownerPartyId: "c1" })], ok)).toBeNull();
  });

  it("refuses more than is free: allocated and planned quantity is held", () => {
    const held = lot({ lotId: "b", remaining: 100, allocated: 80, take: 30 });
    expect(mergeError([a, held], ok)).toMatch(/only 20 is free/i);
    expect(mergeError([a, lot({ lotId: "b", remaining: 100, allocated: 80, take: 20 })], ok)).toBeNull();
  });

  it("refuses a zero, negative or non-numeric quantity, and an empty lot", () => {
    expect(mergeError([a, lot({ lotId: "b", take: 0 })], ok)).toMatch(/more than zero/i);
    expect(mergeError([a, lot({ lotId: "b", take: -3 })], ok)).toMatch(/more than zero/i);
    expect(mergeError([a, lot({ lotId: "b", take: NaN })], ok)).toMatch(/more than zero/i);
    expect(mergeError([a, lot({ lotId: "b", take: 1, status: "Depleted" })], ok)).toMatch(/empty/i);
  });
});

describe("planner modes", () => {
  const limits = { max: 500, min: 200 };

  it("full loads first: 1,100 on a 500 machine is 500 + 500 + 100, rebalanced when the remainder is a sliver", () => {
    expect(suggestFill(1100, { max: 500, min: null }).loads).toEqual([500, 500, 100]);
    // min 200: 100 would be a sliver, so the last full load and the remainder are shared: 500 + 300 + 300
    expect(suggestFill(1100, limits).loads).toEqual([500, 300, 300]);
  });

  it("full loads first always adds up to the total", () => {
    for (const t of [1, 199.5, 500, 501, 1234.567891, 2999.999999]) {
      const sum = suggestFill(t, limits).loads.reduce((s, q) => Math.round((s + q) * 1e6) / 1e6, 0);
      expect(sum).toBeCloseTo(t, 5);
    }
  });

  it("even loads combine the lots: 3 lots of 400 on a 500 machine make 3 loads of 400", () => {
    const lots = ["a", "b", "c"].map(id => ({ lotId: id, free: 400 }));
    const p = planByMode("even", lots, { max: 500, min: null });
    expect(p.loads.map(l => l.qty)).toEqual([400, 400, 400]);
    expect(p.loads.every(l => l.lotId === null)).toBe(true);
  });

  it("combining small lots fills a load: 120 + 200 + 180 fit one 500 load", () => {
    const lots = [{ lotId: "a", free: 120 }, { lotId: "b", free: 200 }, { lotId: "c", free: 180 }];
    const p = planByMode("even", lots, { max: 500, min: null });
    expect(p.loads.map(l => l.qty)).toEqual([500]);
    const src = assignSources(p.loads, lots)!;
    expect(src[0]).toEqual([{ lotId: "a", qty: 120 }, { lotId: "b", qty: 200 }, { lotId: "c", qty: 180 }]);
  });

  it("keep apart plans each lot on its own and never lets two lots share a load", () => {
    const lots = [{ lotId: "a", free: 700 }, { lotId: "b", free: 300 }];
    const p = planByMode("apart", lots, { max: 500, min: null });
    expect(p.loads).toEqual([{ qty: 350, lotId: "a" }, { qty: 350, lotId: "a" }, { qty: 300, lotId: "b" }]);
    const src = assignSources(p.loads, lots)!;
    for (const [i, s] of src.entries()) expect(new Set(s.map(x => x.lotId))).toEqual(new Set([p.loads[i].lotId]));
  });

  it("assignSources refuses a load that names a lot it cannot cover, and an unknown lot", () => {
    expect(assignSources([{ qty: 600, lotId: "a" }], [{ lotId: "a", free: 500 }])).toBeNull();
    expect(assignSources([{ qty: 10, lotId: "zzz" }], [{ lotId: "a", free: 500 }])).toBeNull();
  });

  it("a keyed load takes from its lot first and unkeyed loads use what is left, oldest first", () => {
    const lots = [{ lotId: "a", free: 300 }, { lotId: "b", free: 300 }];
    const src = assignSources([{ qty: 300, lotId: "b" }, { qty: 300, lotId: null }], lots)!;
    expect(src[0]).toEqual([{ lotId: "b", qty: 300 }]);
    expect(src[1]).toEqual([{ lotId: "a", qty: 300 }]);
  });
});

describe("merging posts nothing (source guards)", () => {
  const read = (p: string) => readFileSync(join(__dirname, "..", p), "utf8");
  const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  const server = strip(read("lib/dyeing/merge-server.ts"));

  it("the pure rules import no database or network code", () => {
    expect(strip(read("lib/dyeing/merge.ts"))).not.toMatch(/from "@\/db|fetch\(|drizzle/);
  });
  it("the merge writes no journal entry", () => {
    expect(server).not.toMatch(/postJournalEntry|journalEntries|journalLines|postDocument/);
  });
  it("each source is claimed atomically and given back on failure", () => {
    expect(server).toMatch(/>= \$\{nQty\(l\.allocated/);
    expect(server).toMatch(/giveBack/);
  });
  it("negative control: the guard would catch a ledger write", () => {
    expect(strip("await postJournalEntry(orgId, {})")).toMatch(/postJournalEntry/);
  });
  it("the route is a floor operation behind the manufacturing module", () => {
    const route = read("app/api/inventory/merge-lots/route.ts");
    expect(route).toMatch(/canPostInventoryTxn/);
    expect(route).toMatch(/requireModule\(orgId!, "manufacturing"\)/);
  });
});
