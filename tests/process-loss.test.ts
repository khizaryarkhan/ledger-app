import { describe, expect, it } from "vitest";
import {
  apportion, completionError, isDeliverable, leftToRerun, lossVerdict, lotLoss, overTaken, overlapMinutes, qualityStatus, rerunQtyError, toleranceError, toleranceFor,
  type FinishedShare,
} from "@/lib/dyeing/loss";

const T = (min: number) => new Date(Date.UTC(2026, 11, 21, 8, min));
const chk = (name: string, result: string, min: number) => ({ name, result, checkedAt: T(min) });

describe("qualityStatus", () => {
  it("is None with no checks and Passed when every check passes", () => {
    expect(qualityStatus([])).toBe("None");
    expect(qualityStatus([chk("Appearance", "Pass", 1), chk("Strength", "Pass", 2)])).toBe("Passed");
  });
  it("a failed check fails the load, a hold holds it, and a hold outranks a fail", () => {
    expect(qualityStatus([chk("A", "Pass", 1), chk("B", "Fail", 2)])).toBe("Failed");
    expect(qualityStatus([chk("A", "Hold", 1), chk("B", "Pass", 2)])).toBe("Hold");
    expect(qualityStatus([chk("A", "Fail", 1), chk("B", "Hold", 2)])).toBe("Hold");
  });
  it("the latest result per check name counts, so a fail is cleared by a later pass", () => {
    expect(qualityStatus([chk("Strength", "Fail", 1), chk("strength ", "Pass", 5)])).toBe("Passed");
    expect(qualityStatus([chk("Strength", "Pass", 1), chk("Strength", "Fail", 5)])).toBe("Failed");
  });
  it("a recorded order does not matter, time does", () => {
    expect(qualityStatus([chk("S", "Pass", 5), chk("S", "Fail", 1)])).toBe("Passed");
  });
});

describe("isDeliverable", () => {
  it("only a finished load that is not held or failed", () => {
    expect(isDeliverable("Done", "Passed")).toBe(true);
    expect(isDeliverable("Done", "None")).toBe(true);
    expect(isDeliverable("Done", "Hold")).toBe(false);
    expect(isDeliverable("Done", "Failed")).toBe(false);
    expect(isDeliverable("Running", "Passed")).toBe(false);
  });
});

describe("completionError", () => {
  it("accepts a normal finish, including a loss and a gain", () => {
    expect(completionError({ inQty: 500, outQty: 470 })).toBeNull();
    expect(completionError({ inQty: 500, outQty: 505 })).toBeNull();
    expect(completionError({ inQty: 500, outQty: 0 })).toBeNull();
  });
  it("refuses nothing in, a negative out and an absurd out", () => {
    expect(completionError({ inQty: 0, outQty: 5 })).toMatch(/went in/);
    expect(completionError({ inQty: 500, outQty: -1 })).toMatch(/came out/);
    expect(completionError({ inQty: 100, outQty: 450 })).toMatch(/typing slip/);
    expect(completionError({ inQty: NaN, outQty: 1 })).not.toBeNull();
  });
});

describe("apportion", () => {
  it("shares in and out in proportion and the parts add back exactly", () => {
    const r = apportion(500, 470, [{ lotId: "a", qty: 300 }, { lotId: "b", qty: 200 }]);
    expect(r).toEqual([{ lotId: "a", inQty: 300, outQty: 282 }, { lotId: "b", inQty: 200, outQty: 188 }]);
  });
  it("does not lose a fraction to rounding", () => {
    const r = apportion(100, 94, [{ lotId: "a", qty: 1 }, { lotId: "b", qty: 1 }, { lotId: "c", qty: 1 }]);
    expect(r.reduce((s, x) => s + x.inQty, 0)).toBeCloseTo(100, 6);
    expect(r.reduce((s, x) => s + x.outQty, 0)).toBeCloseTo(94, 6);
  });
  it("has nothing to share with no sources", () => {
    expect(apportion(10, 9, [])).toEqual([]);
  });
});

describe("lotLoss", () => {
  const s = (batchId: string, lotId: string, inQty: number, outQty: number, rerun = false): FinishedShare => ({ batchId, rerun, lotId, inQty, outQty });
  it("loss is in minus out over what was loaded, as a percentage", () => {
    const [r] = lotLoss([s("b1", "a", 100, 94)]);
    expect(r).toMatchObject({ lotId: "a", loadedQty: 100, lossQty: 6, finalQty: 94, lossPct: 6, loads: 1 });
  });
  it("two loads of one lot add up", () => {
    const [r] = lotLoss([s("b1", "a", 60, 57), s("b2", "a", 40, 37)]);
    expect(r).toMatchObject({ loadedQty: 100, lossQty: 6, finalQty: 94, loads: 2 });
  });
  it("a re-run adds its own loss but is not new material", () => {
    const [r] = lotLoss([s("b1", "a", 100, 94), s("b2", "a", 94, 92, true)]);
    expect(r).toMatchObject({ loadedQty: 100, lossQty: 8, finalQty: 92, loads: 2 });
    expect(r.lossPct).toBe(8);
  });
  it("a gain is a negative loss", () => {
    expect(lotLoss([s("b1", "a", 100, 102)])[0].lossPct).toBe(-2);
  });
  it("separates lots", () => {
    expect(lotLoss([s("b1", "a", 10, 9), s("b1", "b", 20, 20)]).map(x => x.lotId).sort()).toEqual(["a", "b"]);
  });
});

describe("tolerance and verdict", () => {
  const rules = [{ partyId: null, pct: 4 }, { partyId: "c1", pct: 6 }];
  it("uses the customer's rule, else the default, else none", () => {
    expect(toleranceFor("c1", rules)).toBe(6);
    expect(toleranceFor("c2", rules)).toBe(4);
    expect(toleranceFor(null, rules)).toBe(4);
    expect(toleranceFor("c1", [])).toBeNull();
  });
  it("within, abnormal (with the quantity above tolerance), gain, report-only and none", () => {
    expect(lossVerdict(3, 4, 100).kind).toBe("within");
    expect(lossVerdict(4, 4, 100).kind).toBe("within");
    expect(lossVerdict(7, 4, 100)).toEqual({ kind: "abnormal", abnormalQty: 3 });
    expect(lossVerdict(-1, 4, 100).kind).toBe("gain");
    expect(lossVerdict(9, null, 100).kind).toBe("report");
    expect(lossVerdict(null, 4, 0).kind).toBe("none");
  });
  it("validates a tolerance", () => {
    expect(toleranceError(0)).toBeNull();
    expect(toleranceError(100)).toBeNull();
    expect(toleranceError(-1)).not.toBeNull();
    expect(toleranceError(101)).not.toBeNull();
    expect(toleranceError("4")).not.toBeNull();
  });
});

describe("overlapMinutes", () => {
  it("counts only the part inside the window", () => {
    expect(overlapMinutes(T(0), T(120), T(30), T(60))).toBe(30);
    expect(overlapMinutes(T(30), T(60), T(0), T(120))).toBe(30);
  });
  it("is zero when apart and treats an open stoppage as running to the end of the window", () => {
    expect(overlapMinutes(T(0), T(10), T(20), T(30))).toBe(0);
    expect(overlapMinutes(T(0), T(100), T(40), null)).toBe(60);
  });
});

describe("leftToRerun", () => {
  it("leaves out what was delivered or is already being run again, lot by lot", () => {
    const shares = [{ lotId: "a", outQty: 250 }, { lotId: "b", outQty: 240 }];
    expect(leftToRerun(shares, [])).toEqual([{ lotId: "a", qty: 250 }, { lotId: "b", qty: 240 }]);
    expect(leftToRerun(shares, [{ lotId: "a", qty: 250 }, { lotId: "b", qty: 40 }, { lotId: "b", qty: 100 }])).toEqual([{ lotId: "b", qty: 100 }]);
  });
});

describe("overTaken", () => {
  it("notices when a re-run and a delivery took the same goods", () => {
    const shares = [{ lotId: "a", outQty: 100 }];
    expect(overTaken(shares, [{ lotId: "a", qty: 60 }, { lotId: "a", qty: 40 }])).toBe(false);
    expect(overTaken(shares, [{ lotId: "a", qty: 100 }, { lotId: "a", qty: 5 }])).toBe(true);
  });
});

describe("rerunQtyError", () => {
  it("allows up to what came out, less what re-runs already cover", () => {
    expect(rerunQtyError(94, 94, 0)).toBeNull();
    expect(rerunQtyError(50, 94, 40)).toBeNull();
    expect(rerunQtyError(60, 94, 40)).toMatch(/54/);
    expect(rerunQtyError(0, 94, 0)).toMatch(/quantity/);
  });
});
