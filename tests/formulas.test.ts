import { describe, expect, it } from "vitest";
import { attachError, canEditFormula, groupBySteps, lineErrors, nextVersion, scaleFormula, statusChangeError, type FormulaLineInput } from "@/lib/formulas/formula";

const items = new Map([
  ["dye", { name: "Dye A", baseUom: "g" }],
  ["salt", { name: "Salt", baseUom: "kg" }],
  ["acid", { name: "Acid", baseUom: "kg" }],
  ["thing", { name: "Counted thing", baseUom: "each" }],
]);
const L = (over: Partial<FormulaLineInput>): FormulaLineInput => ({ itemId: "dye", basis: "pct_weight", amount: 2, ...over });

describe("scaleFormula", () => {
  it("scales a percentage of load weight and converts to the item's stock unit", () => {
    const r = scaleFormula([L({ amount: 2.5 })], { loadQty: 400, loadUom: "kg", mediumRatio: null }, items);
    if ("error" in r) throw new Error(r.error);
    // 2.5 % of 400 kg = 10 kg = 10,000 g
    expect(r.lines[0].qty).toBe(10000);
    expect(r.lines[0].baseUom).toBe("g");
    expect(r.mediumLitres).toBeNull();
  });
  it("scales an amount per litre by the medium ratio and the line's own unit", () => {
    const r = scaleFormula([L({ itemId: "salt", basis: "per_litre", amount: 50, unit: "g" })], { loadQty: 100, loadUom: "kg", mediumRatio: 8 }, items);
    if ("error" in r) throw new Error(r.error);
    // 800 L x 50 g = 40,000 g = 40 kg
    expect(r.mediumLitres).toBe(800);
    expect(r.lines[0].qty).toBe(40);
  });
  it("uses the item's own unit for a per-litre line with none given", () => {
    const r = scaleFormula([L({ itemId: "acid", basis: "per_litre", amount: 0.002 })], { loadQty: 500, loadUom: "kg", mediumRatio: 10 }, items);
    if ("error" in r) throw new Error(r.error);
    expect(r.lines[0].qty).toBe(10); // 5000 L x 0.002 kg
  });
  it("refuses instead of guessing when units cannot be converted", () => {
    const r = scaleFormula([L({ itemId: "thing" })], { loadQty: 100, loadUom: "kg", mediumRatio: null }, items);
    expect("error" in r && r.error).toMatch(/cannot be converted/);
  });
  it("refuses a percentage when the load has no unit, and a per-litre line with no ratio", () => {
    expect("error" in scaleFormula([L({})], { loadQty: 100, loadUom: null, mediumRatio: null }, items)).toBe(true);
    expect("error" in scaleFormula([L({ basis: "per_litre" })], { loadQty: 100, loadUom: "kg", mediumRatio: null }, items)).toBe(true);
  });
  it("refuses an empty load and a vanished item", () => {
    expect("error" in scaleFormula([L({})], { loadQty: 0, loadUom: "kg", mediumRatio: null }, items)).toBe(true);
    expect("error" in scaleFormula([L({ itemId: "gone" })], { loadQty: 10, loadUom: "kg", mediumRatio: null }, items)).toBe(true);
  });
  it("keeps six decimals and does not lose a tiny quantity", () => {
    const r = scaleFormula([L({ itemId: "salt", amount: 0.0001 })], { loadQty: 10, loadUom: "kg", mediumRatio: null }, items);
    if ("error" in r) throw new Error(r.error);
    expect(r.lines[0].qty).toBe(0.00001);
  });
});

describe("lineErrors", () => {
  it("accepts a good formula", () => {
    expect(lineErrors([L({}), L({ itemId: "salt", basis: "per_litre", amount: 5 })], { mediumRatio: 10 })).toEqual([]);
  });
  it("names every problem", () => {
    const e = lineErrors([L({ amount: 0 }), L({ amount: 5000 }), L({ itemId: "" }), L({ basis: "nope" })], { mediumRatio: null });
    expect(e.length).toBeGreaterThanOrEqual(4);
  });
  it("refuses a per-litre line with no medium ratio", () => {
    expect(lineErrors([L({ basis: "per_litre" })], { mediumRatio: null })[0]).toMatch(/medium ratio/);
  });
  it("refuses the same item twice in one step, allows it in different steps", () => {
    expect(lineErrors([L({ step: "Main" }), L({ step: "main" })], { mediumRatio: null }).length).toBe(1);
    expect(lineErrors([L({ step: "Main" }), L({ step: "Rinse" })], { mediumRatio: null })).toEqual([]);
  });
  it("refuses an empty formula", () => {
    expect(lineErrors([], { mediumRatio: null })).toHaveLength(1);
  });
});

describe("status rules", () => {
  it("only a draft or trial formula is editable", () => {
    expect(canEditFormula("Draft") && canEditFormula("Trial")).toBe(true);
    expect(canEditFormula("Approved") || canEditFormula("Retired")).toBe(false);
  });
  it("an approved formula can only be retired, a retired one is final", () => {
    expect(statusChangeError("Approved", "Retired", [])).toBeNull();
    expect(statusChangeError("Approved", "Draft", [])).toMatch(/cannot become/);
    expect(statusChangeError("Retired", "Approved", [])).toMatch(/cannot become/);
  });
  it("approving needs the latest trial approved when there are trials", () => {
    expect(statusChangeError("Trial", "Approved", [])).toBeNull();
    expect(statusChangeError("Trial", "Approved", [{ decision: "Approved" }])).toBeNull();
    expect(statusChangeError("Trial", "Approved", [{ decision: "Approved" }, { decision: "Pending" }])).toMatch(/waiting/);
    expect(statusChangeError("Trial", "Approved", [{ decision: "Approved" }, { decision: "Adjust" }])).toMatch(/adjustment/);
    expect(statusChangeError("Trial", "Approved", [{ decision: "Rejected" }])).toMatch(/rejected/);
  });
});

describe("attachError", () => {
  const f = { status: "Approved", partyId: "c1", code: "FM-0001", version: 2 };
  it("allows an approved formula on a planned load of the same customer", () => {
    expect(attachError(f, { status: "Planned", ownerPartyId: "c1" })).toBeNull();
  });
  it("allows a formula with no customer on any load", () => {
    expect(attachError({ ...f, partyId: null }, { status: "Planned", ownerPartyId: "c9" })).toBeNull();
  });
  it("refuses a draft, another customer's formula, and a load already started", () => {
    expect(attachError({ ...f, status: "Draft" }, { status: "Planned", ownerPartyId: "c1" })).toMatch(/only an approved/);
    expect(attachError(f, { status: "Planned", ownerPartyId: "c2" })).toMatch(/different customer/);
    expect(attachError(f, { status: "Running", ownerPartyId: "c1" })).toMatch(/not started/);
  });
});

describe("helpers", () => {
  it("groups lines into steps in order", () => {
    const g = groupBySteps([{ step: "Rinse", sortOrder: 3 }, { step: "Main", sortOrder: 1 }, { step: "Main", sortOrder: 2 }]);
    expect(g.map(x => x.step)).toEqual(["Main", "Rinse"]);
    expect(g[0].lines).toHaveLength(2);
  });
  it("numbers the next version", () => {
    expect(nextVersion([])).toBe(1);
    expect(nextVersion([1, 3, 2])).toBe(4);
  });
});
