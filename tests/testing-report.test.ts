import { describe, expect, it } from "vitest";
import { NO_LIMITS, computedResult, finalResult, lineVerdict, mergeLimits, metricsFor, readFigures, readLimits , isJudged, worstOf } from "@/lib/dyeing/testing";

const fabric = { trim: false, reqGsm: 180, reqWidth: 60 };
const limits = { ...NO_LIMITS, gsmTolPct: 5, shrinkLPct: 5, minFastness: 4, phMin: 4.5, phMax: 7.5 };
const good = { finGsm: 182, shrinkL: -4, washChange: 4.5, washStain: 4, rubDry: 4, rubWet: 4, ph: 7 };

describe("testing report", () => {
  it("passes what is inside every limit and fails what is not", () => {
    expect(computedResult([lineVerdict(fabric, good, limits)])).toBe("Pass");
    const bad = lineVerdict(fabric, { ...good, shrinkL: -6, finGsm: 200 }, limits);
    expect(bad.failures).toHaveLength(2);
    expect(computedResult([bad])).toBe("Fail");
  });

  it("holds when a limited figure is missing, and gives no verdict where there is no limit", () => {
    const { finGsm, ...rest } = good;
    expect(computedResult([lineVerdict(fabric, rest, limits)])).toBe("Hold");
    expect(lineVerdict(fabric, {}, NO_LIMITS)).toEqual({ failures: [], missing: [] });
  });

  it("asks trims for no fabric metric", () => {
    expect(metricsFor(true).map(m => m.key)).toEqual(["washChange", "washStain", "rubDry", "rubWet", "ph"]);
    expect(readFigures({ finGsm: 500, ph: 7 }, true, "Tape")).toEqual({ figures: { ph: 7 } });
    const trim = { trim: true, reqGsm: 180, reqWidth: null };
    expect(computedResult([lineVerdict(trim, good, limits)])).toBe("Pass");
  });

  it("refuses figures off their scale", () => {
    expect(readFigures({ washChange: 4.2 }, false, "Body")).toHaveProperty("error");
    expect(readFigures({ ph: 15 }, false, "Body")).toHaveProperty("error");
    expect(readFigures({ shrinkL: "-4.5", torque: "" }, false, "Body")).toEqual({ figures: { shrinkL: -4.5 } });
  });

  it("lets only an admin pass a fail, with a reason, and never passes a missing figure", () => {
    expect(finalResult("Fail", "Pass", false, "ok")).toHaveProperty("error");
    expect(finalResult("Fail", "Pass", true, " ")).toHaveProperty("error");
    expect(finalResult("Fail", "Pass", true, "Buyer accepted")).toEqual({ result: "Pass", concession: "Buyer accepted" });
    expect(finalResult("Hold", "Pass", true, "x")).toHaveProperty("error");
    expect(finalResult("Fail", "Pass", true, "x", true)).toHaveProperty("error");
    expect(finalResult("Pass", "Hold", false, null)).toEqual({ result: "Hold", concession: null });
  });

  it("takes the exporter's limit first, then the organisation's, then the receiving GSM tolerance", () => {
    const m = mergeLimits({ shrinkLPct: 3 }, { shrinkLPct: 5, torquePct: 4 }, 6);
    expect([m.shrinkLPct, m.torquePct, m.gsmTolPct]).toEqual([3, 4, 6]);
    expect(readLimits({ phMin: 8, phMax: 6 })).toHaveProperty("error");
    expect(readLimits({ minFastness: 6 })).toHaveProperty("error");
  });
});

describe("several batches, and goods nobody set a limit for", () => {
  it("speaks with the batch furthest from what was asked, not the last one measured", () => {
    expect(worstOf([238, 222], 220)).toBe(238);
    expect(worstOf([222, 238], 220)).toBe(238);
    expect(worstOf([238, 222], null)).toBe(222);
    expect(worstOf([], 220)).toBeNull();
  });
  it("is judged only when a limit applies to these goods", () => {
    const body = { trim: false, reqGsm: 220, reqWidth: null }, trim = { trim: true, reqGsm: null, reqWidth: null };
    expect(isJudged([body], NO_LIMITS)).toBe(false);
    expect(isJudged([body], { ...NO_LIMITS, gsmTolPct: 5 })).toBe(true);
    // A GSM limit says nothing about a trim, or about a fabric nobody gave a GSM for.
    expect(isJudged([trim], { ...NO_LIMITS, gsmTolPct: 5 })).toBe(false);
    expect(isJudged([{ ...body, reqGsm: null }], { ...NO_LIMITS, gsmTolPct: 5 })).toBe(false);
  });
});
