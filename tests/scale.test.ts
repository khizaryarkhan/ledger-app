import { describe, expect, it } from "vitest";
import { readScaleLine, settled, takeLines, weightFor, type ScaleReading } from "@/lib/dyeing/scale";

describe("reading a scale's line", () => {
  it.each([
    ["ST,GS,+  12.345kg", { value: 12.345, unit: "kg", stable: true }], ["US,GS,+  12.301kg", { value: 12.301, unit: "kg", stable: false }],
    ["S S     100.00 g", { value: 100, unit: "g", stable: true }], ["S D      99.87 g", { value: 99.87, unit: "g", stable: false }],
    ["\x02   0.500 kg \x03", { value: 0.5, unit: "kg", stable: null }], ["ST,NT,-   1.20 g", { value: -1.2, unit: "g", stable: true }],
  ])("%j", (line, want) => expect(readScaleLine(line)).toEqual(want));
  it.each(["", "OL", "ST,OL,+99999kg", "S +", "S I", "12.345", "hello"])("does not use %j", line => expect(readScaleLine(line)).toBeNull());
  it("a line that arrives in pieces is put together", () => {
    const a = takeLines("", "ST,GS,+ 1.0"), b = takeLines(a.rest, "0kg\r\nST,GS");
    expect([a.lines, b.lines, b.rest]).toEqual([[], ["ST,GS,+ 1.00kg"], "ST,GS"]);
  });
});

describe("taking a weight", () => {
  const r = (value: number, stable: boolean | null = null, unit = "g"): ScaleReading => ({ value, unit, stable });
  it("only when the scale is still", () => {
    expect(settled([r(5, true)])?.value).toBe(5); expect(settled([r(5, true), r(6, false)])).toBeNull();
    expect(settled([r(5), r(5)])).toBeNull(); expect(settled([r(4), r(5), r(5), r(5)])?.value).toBe(5); expect(settled([])).toBeNull();
  });
  it("in the ingredient's own unit", () => {
    expect(weightFor(r(1250, true), "kg")).toEqual({ qty: 1.25 }); expect(weightFor(r(2.5, true, "kg"), "g")).toEqual({ qty: 2500 }); expect(weightFor(r(0.4, true), "kg")).toEqual({ qty: 0.0004 });
  });
  it("never something else", () => {
    for (const [reading, uom] of [[null, "kg"], [r(0, true), "kg"], [r(-1, true), "kg"], [r(5, true), "L"], [r(5, true), null]] as const) expect("why" in weightFor(reading, uom)).toBe(true);
  });
});
