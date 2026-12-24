import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { countContra, openingCountError, expiryDateError, lotExpiryChanges } from "@/lib/inventory/adjustment-rules";

// Opening stock is not a count gain. A gain credits Inventory adjustments (a
// cost-of-sales account), which would overstate the first period's margin by
// the whole value of the stock a company started with.
describe("opening stock", () => {
  const found = [{ itemId: "i1", qty: 10, unitCost: 4 }];

  it("posts against opening equity, an ordinary count against inventory adjustments", () => {
    expect(countContra(true)).toBe("OPENING_EQUITY");
    expect(countContra(false)).toBe("INVENTORY_ADJUSTMENT");
    expect(countContra(undefined)).toBe("INVENTORY_ADJUSTMENT");
  });

  it("an ordinary count is never refused by the opening rule", () => {
    expect(openingCountError({ lines: [{ lotId: "l1", countedQty: 3 }] })).toBeNull();
    expect(openingCountError({ opening: false, found })).toBeNull();
  });

  it("accepts new stock with a quantity and a cost", () => {
    expect(openingCountError({ opening: true, found })).toBeNull();
  });

  it("refuses to change an existing lot as opening stock", () => {
    expect(openingCountError({ opening: true, lines: [{ lotId: "l1", countedQty: 3 }], found })).toMatch(/new stock only/);
  });

  it("refuses opening stock with nothing entered, or with no cost", () => {
    expect(openingCountError({ opening: true })).toMatch(/quantity and unit cost/);
    expect(openingCountError({ opening: true, found: [{ itemId: "i1", qty: 0, unitCost: 4 }] })).toMatch(/quantity and unit cost/);
    expect(openingCountError({ opening: true, found: [{ itemId: "i1", qty: 5, unitCost: 0 }] })).toMatch(/unit cost above zero/);
  });

  // The poster must actually use the rule: with the opening branch removed,
  // opening stock would silently post as a count gain again.
  it("the count poster routes opening stock to opening equity", () => {
    const src = readFileSync(join(process.cwd(), "lib/inventory/adjustments.ts"), "utf8");
    expect(src).toContain("openingCountError(input)");
    expect(src).toContain("openingEquityAccountId(orgId)");
    expect(src).toMatch(/accountId: openingEquity, credit: amount/);
  });
});

describe("expiry date on counted-in stock", () => {
  const found = (expiryDate?: string) => ({ found: [{ itemId: "i1", qty: 5, unitCost: 4, expiryDate }] });
  it("is optional, and a past date is allowed", () => {
    expect(expiryDateError(found())).toBeNull();
    expect(expiryDateError(found(""))).toBeNull();
    expect(expiryDateError(found("2020-01-31"))).toBeNull();
    expect(expiryDateError(found("2028-02-29"))).toBeNull();
  });
  it("refuses a date that does not exist", () => {
    for (const bad of ["2027-02-29", "2027-13-01", "2027-04-31", "31/12/2027", "0000-01-01"]) {
      expect(expiryDateError(found(bad))).toMatch(/real date/);
    }
  });
  it("is checked before posting and saved on the new lot", () => {
    const src = readFileSync("lib/inventory/adjustments.ts", "utf8");
    expect(src).toContain("expiryDateError(input)");
    expect(src).toContain("expiryDate: f.expiryDate || null");
  });
});

describe("expiry date on lots already in stock", () => {
  it("cleans the changes: blank clears, the last entry for a lot wins", () => {
    expect(lotExpiryChanges([{ lotId: "a", expiryDate: "2027-01-31" }, { lotId: "b", expiryDate: "" }, { lotId: "a", expiryDate: "2027-02-28" }]))
      .toEqual({ changes: [{ lotId: "a", expiryDate: "2027-02-28" }, { lotId: "b", expiryDate: null }] });
  });
  it("refuses nothing to change, a missing lot and a bad date", () => {
    for (const bad of [undefined, [], [{ expiryDate: "2027-01-01" }], [{ lotId: "a", expiryDate: "2027-02-30" }], [{ lotId: "a" }], [{ lotId: "a", expiryDate: 20270101 }]]) {
      expect(lotExpiryChanges(bad)).toHaveProperty("error");
    }
  });
  it("checks every lot, including ownership, before writing any", () => {
    const src = readFileSync("lib/inventory/adjustments.ts", "utf8");
    const fn = src.slice(src.indexOf("export async function setLotExpiry"), src.indexOf("export async function lotsForItem"));
    expect(fn.indexOf("ownerPartyId) err(")).toBeGreaterThan(0);
    expect(fn.indexOf("ownerPartyId) err(")).toBeLessThan(fn.indexOf("db.update(inventoryLots)"));
  });
});
