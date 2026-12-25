import { describe, expect, it } from "vitest";
import { STATIONS, atStation, batchStep, inTab, matches } from "@/lib/dyeing/batch-list";

const row = (o: object = {}) => ({ status: "Planned", formula: null, dyeLotId: null, quality: "None", ...o });

describe("the step offered on a batch row", () => {
  it("asks for a formula first, then the start", () => {
    expect(batchStep(row())?.action).toBe("formula");
    expect(batchStep(row({ formula: { code: "FM-1" } }))?.action).toBe("start");
  });
  it("works a dye lot batch step by step and finishes any other with one entry", () => {
    expect(batchStep(row({ status: "Running", dyeLotId: "d" }))?.action).toBe("work");
    expect(batchStep(row({ status: "Running" }))?.action).toBe("finish");
  });
  it("offers a step on a finished batch only when its quality stops it", () => {
    expect(batchStep(row({ status: "Done", quality: "Failed" }))?.action).toBe("resolve");
    expect(batchStep(row({ status: "Done", quality: "Hold" }))?.action).toBe("resolve");
    expect(batchStep(row({ status: "Done", quality: "Passed" }))).toBeNull();
    expect(batchStep(row({ status: "Done" }))).toBeNull();
    expect(batchStep(row({ status: "Cancelled" }))).toBeNull();
  });
});

it("stops asking about a failed batch once it is being run again", () => {
  const failed = row({ status: "Done", quality: "Failed", batchNo: "PB-1" });
  expect(batchStep(failed, new Set(["PB-1"]))).toBeNull();
  expect(batchStep(failed, new Set(["PB-2"]))?.action).toBe("resolve");
});

describe("floor stations", () => {
  const at = (o: object) => STATIONS.filter(s => atStation(row(o), s));
  it("a planned batch is weighed while the machine waits for it", () => { expect(at({})).toEqual(["kitchen", "machine"]); });
  it("a dye lot batch in the bath belongs to the dye master, and after draining to finishing", () => {
    expect(at({ status: "Running", dyeLotId: "d" })).toEqual(["kitchen", "machine", "shade"]);
    expect(at({ status: "Running", dyeLotId: "d", drainedAt: "2026-12-25", consumed: true })).toEqual(["finishing"]);
  });
  it("inspection lists only goods that are still here and not decided", () => {
    expect(at({ status: "Done", left: 100 })).toEqual(["inspection"]);
    expect(at({ status: "Done", left: 100, quality: "Hold" })).toEqual(["inspection"]);
    expect(at({ status: "Done", left: 0 })).toEqual([]);
    expect(at({ status: "Done", left: 100, quality: "Passed" })).toEqual([]);
    expect(at({ status: "Cancelled" })).toEqual([]);
  });
});

describe("tabs and search", () => {
  it("counts planned and running as work to do", () => {
    expect(["Planned", "Running", "Done", "Cancelled"].filter(s => inTab({ status: s }, "open"))).toEqual(["Planned", "Running"]);
    expect(inTab({ status: "Cancelled" }, "all")).toBe(true);
  });
  it("finds a record by any words, in any order, and skips empty fields", () => {
    expect(matches("navy test", ["Test Textiles", null, "Navy 19-4024"])).toBe(true);
    expect(matches("navy maroon", ["Test Textiles", "Navy"])).toBe(false);
    expect(matches("  ", [null])).toBe(true);
  });
});
