import { describe, it, expect } from "vitest";
import { reachCheck, type ProcessLimit } from "@/lib/dyeing/reach";

const limit: ProcessLimit = { lossPct: 10, maxShortenPct: 8, maxLengthenPct: 8 };
// ratio = (200 x 0.9 x 60) / (60 x R) = 180 / R
const at = (requiredGsm: number, l: ProcessLimit | null = limit) =>
  reachCheck({ greyGsm: 200, greyWidth: 60, greyForm: "open", requiredGsm, requiredWidth: 60, requiredForm: "open" }, l)!;

describe("can the required GSM be reached", () => {
  it("needs both GSMs and both widths", () => {
    expect(reachCheck({ greyGsm: 200, greyWidth: 60, greyForm: "open", requiredGsm: 180, requiredWidth: null, requiredForm: "open" }, limit)).toBeNull();
  });

  it("works out the length factor with loss", () => {
    expect(at(180).ratio).toBeCloseTo(1, 6);
    expect(at(150).changePct).toBeCloseTo(20, 4);      // must lengthen
    expect(at(200).changePct).toBeCloseTo(-10, 4);     // must shorten
  });

  it("doubles a tube width first", () => {
    const r = reachCheck({ greyGsm: 180, greyWidth: 30, greyForm: "tube", requiredGsm: 180, requiredWidth: 60, requiredForm: "open" }, null)!;
    expect(r.ratio).toBeCloseTo(1, 6);
    const s = reachCheck({ greyGsm: 180, greyWidth: 60, greyForm: "open", requiredGsm: 180, requiredWidth: 30, requiredForm: "tube" }, null)!;
    expect(s.ratio).toBeCloseTo(1, 6);
  });

  it("grades against the limit in the direction of the change", () => {
    // 6% lengthen = 3/4 of 8%: still reachable
    expect(at(180 / 1.06).verdict).toBe("Reachable");
    expect(at(180 / 1.061).verdict).toBe("Borderline");
    expect(at(180 / 1.10).verdict).toBe("Borderline");  // a quarter beyond 8%
    expect(at(180 / 1.101).verdict).toBe("Unlikely");
    expect(reachCheck({ greyGsm: 200, greyWidth: 60, greyForm: "open", requiredGsm: 180 / 0.95, requiredWidth: 60, requiredForm: "open" },
      { ...limit, maxShortenPct: 4 })!.verdict).toBe("Borderline");
  });

  it("shows the GSM reachable at that width", () => {
    const r = at(150);
    expect(r.gsmRange![0]).toBeCloseTo(180 / 1.08, 4);
    expect(r.gsmRange![1]).toBeCloseTo(180 / 0.92, 4);
  });

  it("gives no verdict and takes no loss without settings", () => {
    const r = at(180, null);
    expect(r.verdict).toBeNull();
    expect(r.gsmRange).toBeNull();
    expect(r.lossAssumedZero).toBe(true);
    expect(r.ratio).toBeCloseTo(200 / 180, 6);
  });
});
