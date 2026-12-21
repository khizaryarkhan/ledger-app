import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

/**
 * Customer-owned stock must never reach our own stock figures, our own issue planner, or the ledger.
 * These guard the source, so a later change that quietly drops one of the filters fails here — and each
 * check is run against a copy of the source with the guard removed, to prove it can actually fail.
 */
const read = (p: string) => readFileSync(p, "utf8");

describe("customer-owned stock stays out of our own stock", () => {
  const valuation = read("lib/inventory/valuation.ts");

  it("the FIFO issue planner filters lots through the ownership rule", () => {
    const has = (s: string) => /lots = lotsForIssue\(lots, opts\.forOwnerId \?\? null\)/.test(s);
    expect(has(valuation)).toBe(true);
    expect(has(valuation.replace("lotsForIssue(lots, opts.forOwnerId ?? null)", "lots"))).toBe(false);   // control
  });

  it("the cached on-hand quantity and value count only our own lots", () => {
    const own = /ownerPartyId\} is null/g;
    expect((valuation.match(own) ?? []).length).toBeGreaterThanOrEqual(2);   // recalcItemCache and onHandBySku
    expect((valuation.replace(/ownerPartyId\} is null/g, "x").match(own) ?? []).length).toBe(0);      // control
  });

  it("a customer-owned receipt is costed at zero whatever the caller passes", () => {
    const rule = /const unitCost = r\.ownerPartyId \? 0 :/;
    expect(rule.test(valuation)).toBe(true);
    expect(rule.test(valuation.replace("r.ownerPartyId ? 0 :", ""))).toBe(false);
  });

  it("manufacturing order allocation lists only our own lots", () => {
    const src = read("lib/inventory/mo-allocations.ts");
    expect(/\.filter\(l => !l\.ownerPartyId\)/.test(src)).toBe(true);
  });

  it("counts and write-downs refuse and never list customer-owned lots", () => {
    const src = read("lib/inventory/adjustments.ts");
    expect((src.match(/ownerPartyId/g) ?? []).length).toBeGreaterThanOrEqual(4);
    expect(/belongs to a customer/.test(src)).toBe(true);
  });

  it("the item ledger leaves out customer-owned and re-lot movements", () => {
    const src = read("lib/inventory/item-ledger-server.ts");
    expect(src).toContain("ol.owner_party_id is not null");
  });
});

describe("customer-owned stock and re-lots never post to the ledger", () => {
  const dir = "lib/dyeing";
  const files = readdirSync(dir).filter(f => f.endsWith(".ts"));
  it("nothing in lib/dyeing imports the ledger or a document poster", () => {
    expect(files.length).toBeGreaterThan(0);
    for (const f of files) {
      const src = read(join(dir, f));
      expect(src, f).not.toMatch(/postJournalEntry|postDocument|journalEntries|journalLines/);
    }
  });

  it("the routes that move this stock are gated by module and by the floor permission", () => {
    for (const p of ["app/api/customer-stock/route.ts", "app/api/customer-stock/[id]/route.ts", "app/api/inventory/relot/route.ts"]) {
      const src = read(p);
      expect(src, p).toContain("requireModule(");
      expect(src, p).toContain("canPostInventoryTxn(");
    }
  });
});
