import { describe, expect, it } from "vitest";
import { barRuns, code128BValues, CODE128_WIDTHS, START_B, STOP } from "@/lib/barcode/code128";
import { expandLabels, lotBarcode, normaliseScan, pickLabelSize, MAX_LABELS, type LabelLot } from "@/lib/inventory/lot-labels";

const lot = (over: Partial<LabelLot> = {}): LabelLot => ({ lotId: "l1", lotNo: "LOT-S-000123", itemName: "Flour", qty: 100, uom: "kg", ...over });

/** Reads subset-B values back into text, verifying the check value: the round trip a scanner performs. */
function decodeB(values: number[]): string {
  expect(values[0]).toBe(START_B);
  expect(values[values.length - 1]).toBe(STOP);
  const data = values.slice(1, -2), check = values[values.length - 2];
  expect((START_B + data.reduce((s, v, i) => s + v * (i + 1), 0)) % 103).toBe(check);
  return data.map(v => String.fromCharCode(v + 32)).join("");
}

describe("code128BValues", () => {
  it("round-trips an internal lot number", () => {
    expect(decodeB(code128BValues("LOT-S-000123"))).toBe("LOT-S-000123");
  });
  it("matches the published check value for a known string", () => {
    // "A": start B 104 + value 33 x1 = 137 % 103 = 34.
    expect(code128BValues("A")).toEqual([104, 33, 34, 106]);
  });
  it("draws bars whose width is 11 modules per symbol plus a 13-module stop", () => {
    const v = code128BValues("LOT-F-000001");
    expect(barRuns(v).width).toBe(11 * (v.length - 1) + 13);
    expect(v.every(x => x >= 0 && x < CODE128_WIDTHS.length)).toBe(true);
  });
  it("refuses characters it would draw as something else", () => {
    expect(() => code128BValues("LOT é")).toThrow();
    expect(() => code128BValues("a\nb")).toThrow();
    expect(() => code128BValues("")).toThrow();
  });
});

describe("lotBarcode", () => {
  it("returns values for a drawable number and an error otherwise", () => {
    expect("values" in lotBarcode("LOT-S-000123")).toBe(true);
    expect(lotBarcode(null)).toEqual({ error: expect.stringContaining("no internal lot number") });
    expect("error" in lotBarcode("Ünï")).toBe(true);
  });
});

describe("normaliseScan", () => {
  it("strips a symbology prefix, control characters and spaces", () => {
    expect(normaliseScan("]C0LOT-S-000123\r\n")).toBe("LOT-S-000123");
    expect(normaliseScan("  LOT-F-000009\t")).toBe("LOT-F-000009");
  });
  it("leaves a plain code alone and copes with nothing", () => {
    expect(normaliseScan("LOT-S-1")).toBe("LOT-S-1");
    expect(normaliseScan(undefined as any)).toBe("");
  });
  it("caps absurd input", () => {
    expect(normaliseScan("x".repeat(500)).length).toBe(64);
  });
});

describe("expandLabels", () => {
  it("makes one label per lot by default", () => {
    expect(expandLabels([lot(), lot({ lotId: "l2", lotNo: "LOT-S-000124" })])).toHaveLength(2);
  });
  it("repeats a lot's label when copies are asked for", () => {
    const r = expandLabels([lot()], { copies: 3 });
    expect(r.map(x => x.copyNo)).toEqual([1, 2, 3]);
    expect(r.every(x => x.copies === 3 && x.qty === 100)).toBe(true);
  });
  it("makes one label per pack, the last carrying the remainder", () => {
    const r = expandLabels([lot({ qty: 105 })], { packSize: 25 });
    expect(r.map(x => x.qty)).toEqual([25, 25, 25, 25, 5]);
    expect(r.reduce((s, x) => s + x.qty, 0)).toBe(105);
    expect(r[0].copies).toBe(5);
  });
  it("does not make an empty extra pack when the quantity divides evenly", () => {
    expect(expandLabels([lot({ qty: 100 })], { packSize: 25 })).toHaveLength(4);
  });
  it("never makes more than the cap", () => {
    expect(expandLabels([lot({ qty: 100000 })], { packSize: 1 }).length).toBeLessThanOrEqual(MAX_LABELS);
  });
});

describe("lot labels and the scan lookup stay read-only", () => {
  const src = (p: string) => require("node:fs").readFileSync(p, "utf8") as string;
  it("the server half never writes", () => {
    const s = src("lib/inventory/lot-labels-server.ts");
    expect(s).not.toMatch(/\.(insert|update|delete)\(/);
  });
  it("every query in it is scoped to the organisation", () => {
    const s = src("lib/inventory/lot-labels-server.ts");
    // lots, receipts, receipt lines, placements and parties each filter on orgId
    expect((s.match(/orgId, orgId/g) ?? []).length).toBeGreaterThanOrEqual(6);
  });
  it("both routes need a login and the manufacturing module", () => {
    for (const p of ["app/api/inventory/lot-lookup/route.ts", "app/api/inventory/lot-labels/route.ts"]) {
      const s = src(p);
      expect(s).toMatch(/requireOrg\(\)/);
      expect(s).toMatch(/requireModule\(orgId!, "manufacturing"\)/);
    }
  });
});

describe("pickLabelSize", () => {
  it("accepts a known size and falls back otherwise", () => {
    expect(pickLabelSize("3x2")).toBe("3x2");
    expect(pickLabelSize("9x9")).toBe("4x2");
    expect(pickLabelSize(undefined)).toBe("4x2");
  });
});
