import { describe, expect, it } from "vitest";
import { dipGroup, dipProblem, dipStage, dyeTotal, labAmount, labFigure, nextPlace, readAnswer, readDip, released, rowChoices, sameRecipe, strengthOf, type LabLine } from "@/lib/dyeing/lab-dips";
import { sampleStage } from "@/lib/dyeing/samples";

const A = "11111111-1111-4111-8111-111111111111", B = "22222222-2222-4222-8222-222222222222";
const line = (p: Partial<LabLine> = {}): LabLine => ({ itemId: A, itemName: "Red", uom: "kg", basis: "pct_weight", amount: 0.5, unit: null, step: null, stockPct: 1, ...p });

describe("choosing a dye", () => {
  it("a dye's own bottle is 1% until set; 0 is weighed dry", () => expect([undefined, {}, { labStrength: null }, { labStrength: 0.1 }, { labStrength: 0 }].map(strengthOf)).toEqual(["1", "1", "1", "0.1", ""]));
  const all = [{ id: A }, { id: B }], ids = (own: string, rows: string[]) => rowChoices(all, rows.map(itemId => ({ itemId })), own).map(c => c.id);
  it("a dye taken by one row is not offered to the others, and keeps its own place", () => {
    expect(ids("", [A, ""])).toEqual([B]);
    expect(ids(A, [A, ""])).toEqual([A, B]);
    expect(ids("", ["", ""])).toEqual([A, B]);   // empty rows take nothing
    expect(ids("", [A, B, ""])).toEqual([]);
  });
  it("a copied recipe that lists one chemical in two steps keeps both", () => expect(ids(A, [A, A])).toEqual([A, B]));
});

describe("weighing a lab dip", () => {
  it("half a percent on 10 g is 0.05 g, or 5 ml of a 1% solution", () => {
    expect(labAmount(line(), { grams: 10, ratio: null })).toEqual({ grams: 0.05, ml: 5, other: null });
  });
  it("a trace of dye is never rounded away", () => {
    const x = labAmount(line({ amount: 0.005 }), { grams: 10, ratio: null });
    expect([labFigure(x.grams!), labFigure(x.ml!)]).toEqual(["0.0005", "0.05"]);
    expect(labFigure(0.00000012345)).not.toContain("e");
  });
  it("an amount per litre follows the bath: 60 g/l in 200 ml is 12 g", () => {
    expect(labAmount(line({ basis: "per_litre", amount: 60, unit: "g", stockPct: null }), { grams: 10, ratio: 20 }).grams).toBeCloseTo(12);
    expect(labAmount(line({ basis: "per_litre", amount: 2, unit: "ml" }), { grams: 10, ratio: 20 })).toEqual({ grams: null, ml: 0.4, other: null });
    expect(labAmount(line({ basis: "per_litre", amount: 1, unit: "ea" }), { grams: 1000, ratio: 5 }).other).toBe("5 ea");
  });
});

describe("recording a dip", () => {
  it("dyes 10 g unless told otherwise, and keeps six decimals", () => {
    const got = readDip({ lines: [{ itemId: A, basis: "pct_weight", amount: "0.0000014", stockPct: "0.1" }] });
    expect("dip" in got && [got.dip.grams, got.dip.lines[0].amount, got.dip.lines[0].stockPct]).toEqual([10, 0.000001, 0.1]);
  });
  it.each([
    [{ lines: [] }, /at least one/], [{ grams: -1, lines: [] }, /in grams/], [{ ratio: 0, lines: [] }, /liquor ratio/],
    [{ lines: [{ itemId: A, basis: "per_litre", amount: 1 }] }, /needs the liquor ratio/],
    [{ lines: [{ itemId: A, basis: "pct_weight", amount: 1, stockPct: 0 }] }, /strength/],
    [{ sentDate: "2026-02-30", lines: [{ itemId: A, basis: "pct_weight", amount: 1 }] }, /not a real day/],
  ])("refuses %j", (raw, why) => { const got = readDip(raw as any); expect("error" in got && got.error).toMatch(why); });
  it("options follow each other, and a new round starts at A", () => {
    expect(nextPlace([], false)).toEqual({ round: 1, option: "A" });
    const dips = [{ round: 1, option: "A" }, { round: 2, option: "A" }, { round: 2, option: "B" }];
    expect(nextPlace(dips, false)).toEqual({ round: 2, option: "C" });
    expect(nextPlace(dips, true)).toEqual({ round: 3, option: "A" });
    expect(nextPlace([{ round: 1, option: "Z" }], false)).toBeNull();
  });
});

describe("where a sample stands", () => {
  const s = { status: "Open", hasFabric: true, tests: 1 };
  it("dye, send, wait, and back to dyeing when the answer is no", () => {
    expect(sampleStage({ ...s, tests: 0, dips: [] })).toBe("test");
    expect(sampleStage({ ...s, dips: [] })).toBe("formula");
    expect(sampleStage({ ...s, dips: [{ decision: "Pending", sentDate: null }] })).toBe("send");
    expect(sampleStage({ ...s, dips: [{ decision: "Rejected", sentDate: "2026-12-01" }, { decision: "Pending", sentDate: "2026-12-01" }] })).toBe("answer");
    expect(dipStage([{ decision: "Adjust", sentDate: "2026-12-01" }])).toBe("formula");
    expect(sampleStage({ ...s, status: "Closed", dips: [{ decision: "Pending", sentDate: null }] })).toBe("closed");
  });
});

describe("the customer's answer", () => {
  it("a no needs a reason from the list, a yes does not", () => {
    for (const reason of [undefined, "ugly", "toString"]) expect("error" in readAnswer({ decision: "Adjust", decidedOn: "2026-12-29", reason })).toBe(true);
    expect(readAnswer({ decision: "Rejected", decidedOn: "2026-12-29", reason: "dark", covers: [B] })).toMatchObject({ answer: { reason: "dark", covers: [] } });
    expect(readAnswer({ decision: "Approved", decidedOn: "2026-12-29", itemId: A, covers: [B, B], bulkRatio: "8" })).toMatchObject({ answer: { itemId: A, covers: [B], bulkRatio: 8 } });
    expect("error" in readAnswer({ decision: "Approved", decidedOn: "2026-12-29", covers: ["x"] })).toBe(true);
    expect("error" in readAnswer({ decision: "Pending", decidedOn: "2026-12-29" })).toBe(true);
  });
  it("the same amounts are the same formula, whatever their order", () => {
    const x = line(), y = line({ itemId: B, amount: 2 });
    expect(sameRecipe([x, y], [y, x])).toBe(true);
    expect(sameRecipe([x], [line({ amount: 0.500001 })])).toBe(false);
    expect(sameRecipe([x], [x, y])).toBe(false);
  });
});

describe("what an approval releases", () => {
  const colour = { id: "c", items: ["body", "rib"] };
  it("an order colour waits until every fabric under it is approved", () => {
    expect(released(new Set(["body"]), [colour], []).colours).toEqual([]);
    expect(released(new Set(["body", "rib"]), [colour], []).colours).toEqual([colour]);
    expect(released(new Set(["body"]), [{ id: "empty", items: [] }], []).colours).toEqual([]);
  });
  it("a dye lot is released only when no other order in it still waits", () => {
    const lot = { id: "l", items: ["body"], waitsFor: ["c", "d"] };
    expect(released(new Set(["body", "rib"]), [colour], [lot]).lots).toEqual([]);
    expect(released(new Set(["body", "rib"]), [colour, { id: "d", items: ["body"] }], [lot]).lots).toEqual([lot]);
    expect(released(new Set(["body"]), [], [{ ...lot, waitsFor: [] }]).lots).toHaveLength(1);
    expect(released(new Set(["rib"]), [], [{ ...lot, waitsFor: [] }]).lots).toEqual([]);
  });
});

describe("the two lists of the lab dip window", () => {
  const l = (p: object = {}) => ({ itemId: A, basis: "pct_weight", amount: "2", step: "", ...p });
  const name = (id: string) => (id === A ? "Navy" : id === B ? "Salt" : undefined);
  it("goes by what the item is, and by how it is given when nobody said", () => {
    expect([dipGroup("Dyes", "per_litre"), dipGroup("Chemicals", "pct_weight"), dipGroup(null, "pct_weight"), dipGroup("Other", "per_litre")]).toEqual(["dye", "chemical", "dye", "chemical"]);
  });
  it("says what is missing by name", () => {
    expect(dipProblem([l({ itemId: "", amount: "" })], "", name)).toMatch(/at least one dye/);
    expect(dipProblem([l({ itemId: "" })], "", name)).toMatch(/which dye or chemical the 2 is for/);
    expect(dipProblem([l({ amount: "" })], "", name)).toBe("Navy: type how much.");
    expect(dipProblem([l({ amount: "0" })], "", name)).toBe("Navy: type how much.");
    expect(dipProblem([l(), l({ amount: "1" })], "", name)).toMatch(/Navy is on the list twice/);
    expect(dipProblem([l(), l({ step: "Top up" })], "", name)).toBeNull();
    expect(dipProblem([l(), l({ itemId: B, basis: "per_litre", amount: "60" })], "", name)).toMatch(/how much water/);
    expect(dipProblem([l(), l({ itemId: B, basis: "per_litre", amount: "60" }), l({ itemId: "", amount: "" })], "20", name)).toBeNull();
  });
  it("adds up only what is given as a share of the fabric", () => {
    expect(dyeTotal([l({ amount: "0.1" }), l({ amount: "0.2" }), l({ amount: "" }), l({ basis: "per_litre", amount: "60" })])).toBe(0.3);
  });
});
