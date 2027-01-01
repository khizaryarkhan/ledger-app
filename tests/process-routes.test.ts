import { describe, expect, it } from "vitest";
import { BUILT_IN_ROUTES, lineRoute, readSteps, type LineFacts } from "@/lib/dyeing/routes";

const facts = (more: Partial<LineFacts> = {}): LineFacts =>
  ({ processes: ["Reactive"], fabricType: "fabric", lycra: false, greyForm: "tube", reqForm: "open", finishes: [], ...more });
const steps = (more: Partial<LineFacts> = {}) => lineRoute(BUILT_IN_ROUTES, facts(more)).steps.join(" ");

describe("process routes", () => {
  it("slits only tube grey that is wanted open", () => {
    expect(steps()).toBe("dye hydro slit dry stenter compact");
    expect(steps({ greyForm: "open" })).toBe("dye hydro dry stenter compact");
    expect(steps({ reqForm: "tube" })).toBe("dye hydro dry compact");
    expect(lineRoute(BUILT_IN_ROUTES, facts({ greyForm: "open", reqForm: "tube" })).warnings).toHaveLength(1);
  });

  it("picks the most specific route: Lycra, trim, wash only", () => {
    expect(steps({ lycra: true })).toBe("heat_set dye hydro slit dry stenter compact");
    expect(steps({ fabricType: "trim", reqForm: null, greyForm: null })).toBe("dye hydro dry");
    expect(steps({ processes: ["Wash only"] })).toBe("dye hydro dry");
  });

  it("adds a finish before final compaction, or at the end", () => {
    expect(steps({ finishes: ["Peached", "Softened"] })).toBe("dye hydro slit dry stenter peach compact");
    expect(steps({ fabricType: "trim", reqForm: null, finishes: ["Brushed"] })).toBe("dye hydro dry brush");
  });

  it("puts heat-set before dyeing, compacting last, and leaves in-bath treatments off the steps", () => {
    expect(steps({ finishes: ["Heat-set", "Bio-polish", "Peached"] })).toBe("heat_set dye hydro slit dry stenter peach compact");
    expect(steps({ fabricType: "trim", reqForm: null, finishes: ["Compacted", "Brushed"] })).toBe("dye hydro dry brush compact");
  });

  it("uses a basic route when nothing matches and the built-in ones when none are saved", () => {
    expect(lineRoute([], facts()).name).toBe("Open width");
    expect(lineRoute(BUILT_IN_ROUTES, facts({ fabricType: null, reqForm: null, greyForm: null })).steps).toEqual(["dye", "hydro", "dry"]);
  });

  it("checks an edited step list", () => {
    expect(readSteps(["dye", "dry"])).toEqual({ steps: ["dye", "dry"] });
    expect(readSteps(["dry"])).toHaveProperty("error");
    expect(readSteps(["dye", "dye"])).toHaveProperty("error");
    expect(readSteps(["dye", "boil"])).toHaveProperty("error");
  });
});

describe("a fabric whose fibres nobody knows", () => {
  const warnings = (more: object) => lineRoute(BUILT_IN_ROUTES, { processes: ["Reactive"], fabricType: "fabric", lycra: false, greyForm: "open", reqForm: "open", finishes: [], ...more }).warnings;
  it("says that heat-setting may be missing", () => {
    expect(warnings({ fibresUnknown: true }).join()).toMatch(/Test the fabric/);
    expect(warnings({})).toEqual([]);
  });
});
