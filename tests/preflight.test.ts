import { describe, expect, it } from "vitest";
import { cleanDownMinutes, needsCleanDown, preflight, requiresLabDip, shortages, suggestOrder } from "@/lib/dyeing/preflight";
import { qualityStatus } from "@/lib/dyeing/loss";

describe("the wet shade check", () => {
  const at = (name: string, result: string, min: number) => ({ name, result, checkedAt: new Date(2026, 11, 23, 10, min) });
  it("is not an inspection on its own, and a later check supersedes it", () => {
    expect(qualityStatus([at("Colour in the bath", "Pass", 1)])).toBe("None");
    expect(qualityStatus([at("Colour in the bath", "Fail", 1)])).toBe("Failed");
    expect(qualityStatus([at("Colour in the bath", "Fail", 1), at("Appearance", "Pass", 2)])).toBe("Passed");
    expect(qualityStatus([at("Colour in the bath", "Pass", 1), at("Appearance", "Fail", 2)])).toBe("Failed");
  });
});

describe("shade order", () => {
  it("runs light to dark, then by date", () => {
    const got = suggestOrder([
      { no: "a", depth: "dark", due: "2026-12-20" }, { no: "b", depth: "light", due: "2026-12-30" },
      { no: "c", depth: "light", due: "2026-12-25" }, { no: "d", depth: null, due: null }, { no: "e", depth: "medium", due: null },
    ]);
    expect(got.map(x => x.no)).toEqual(["c", "b", "e", "a", "d"]);
  });

  it("cleans down only when going lighter, counting the batch before the day", () => {
    expect(needsCleanDown("dark", "light")).toBe(true);
    expect(needsCleanDown("light", "dark")).toBe(false);
    expect(needsCleanDown(null, "light")).toBe(false);
    expect(cleanDownMinutes("dark", ["light", "dark", "medium"], 90)).toBe(180);
    expect(cleanDownMinutes(null, ["light", "dark"], 90)).toBe(0);
    expect(cleanDownMinutes("dark", ["light"], null)).toBe(0);
  });
});

describe("pre-flight", () => {
  const facts = { labDipBlocks: false, hasFormula: true, short: [], previousDarker: null, underMin: null, depthNotAllowed: null };

  it("needs a lab dip for dyeing processes, not wash only, unless the organisation says otherwise", () => {
    expect(requiresLabDip(["Reactive"], null)).toBe(true);
    expect(requiresLabDip(["Wash only"], null)).toBe(false);
    expect(requiresLabDip(null, null)).toBe(false);
    expect(requiresLabDip(["Reactive"], ["Disperse"])).toBe(false);
    expect(requiresLabDip(["Disperse", "Reactive"], ["Reactive"])).toBe(true);
  });

  it("blocks only on a pending lab dip and warns on the rest", () => {
    expect(preflight(facts)).toEqual({ blocks: [], warnings: [] });
    const got = preflight({ ...facts, labDipBlocks: true, hasFormula: false, short: ["Salt"], previousDarker: "Navy", underMin: 100, depthNotAllowed: "dark" });
    expect(got.blocks).toHaveLength(1);
    expect(got.warnings).toHaveLength(5);
  });

  it("shares stock by date", () => {
    const got = shortages([
      { batchId: "late", day: "2026-12-25", itemId: "s", name: "Salt", qty: 6 },
      { batchId: "soon", day: "2026-12-24", itemId: "s", name: "Salt", qty: 6 },
    ], new Map([["s", 10]]));
    expect([...got]).toEqual([["late", ["Salt"]]]);
  });
});
