import { describe, it, expect } from "vitest";
import { drawsFromRolls, packRolls, parseRolls, rollTotal } from "@/lib/dyeing/rolls";

const rolls = (...w: number[]) => w.map((weight, i) => ({ id: `r${i}`, weight }));

describe("reading a roll list", () => {
  it("takes weights on lines or separated by spaces and commas, with an optional roll number", () => {
    const got = parseRolls("24.6 25\nR12 = 23.9, 7:22");
    expect(got.error).toBeNull();
    expect(got.rolls).toEqual([{ weight: 24.6, tag: null }, { weight: 25, tag: null }, { weight: 23.9, tag: "R12" }, { weight: 22, tag: "7" }]);
    expect(rollTotal(got.rolls)).toBe(95.5);
  });
  it("is empty for an empty box and refuses anything that is not a weight", () => {
    expect(parseRolls("  \n ")).toEqual({ rolls: [], error: null });
    expect(parseRolls("24.6 abc").error).toMatch(/abc/);
    expect(parseRolls("0").error).toMatch(/more than zero/);
    expect(parseRolls("-5").error).not.toBeNull();
  });
});

describe("grouping whole rolls into batches", () => {
  it("uses the fewest batches that fit and keeps them level", () => {
    const plan = packRolls(rolls(100, 100, 100, 100, 100, 100), { max: 250, min: null }, "even");
    expect(plan.loads.map(l => l.qty)).toEqual([200, 200, 200]);
    expect(plan.loads.flatMap(l => l.rollIds).sort()).toEqual(["r0", "r1", "r2", "r3", "r4", "r5"]);
  });
  it("swaps rolls to bring uneven batches closer", () => {
    expect(packRolls(rolls(40, 30, 30, 25, 25), { max: 100, min: null }, "even").loads.map(l => l.qty).sort()).toEqual([70, 80]);
  });
  it("adds a batch when whole rolls cannot fit the arithmetic minimum", () => {
    expect(packRolls(rolls(60, 60, 60), { max: 100, min: null }, "even").loads).toHaveLength(3);
  });
  it("can fill each batch before starting the next", () => {
    expect(packRolls(rolls(40, 30, 30, 20), { max: 100, min: null }, "full").loads.map(l => l.qty)).toEqual([100, 20]);
  });
  it("leaves out a roll the machine cannot take and says so, and warns under the smallest batch", () => {
    const plan = packRolls(rolls(600, 20), { max: 500, min: 50 }, "even");
    expect(plan.loads).toEqual([{ qty: 20, rollIds: ["r1"] }]);
    expect(plan.warnings.join(" ")).toMatch(/left out/);
    expect(plan.warnings.join(" ")).toMatch(/smallest/);
  });
});

describe("what each batch takes from each lot", () => {
  const free = [{ id: "a1", lotId: "A", weight: 100.004 }, { id: "a2", lotId: "A", weight: 100 }, { id: "b1", lotId: "B", weight: 50 }];
  const lots = () => new Map([["A", 200], ["B", 50]]);
  it("adds up the chosen rolls per lot and trims a few grams over the booked quantity", () => {
    const got = drawsFromRolls([["a1", "b1"], ["a2"]], free, lots());
    expect(got.draws).toEqual([[{ lotId: "A", qty: 100.004 }, { lotId: "B", qty: 50 }], [{ lotId: "A", qty: 99.996 }]]);
  });
  it("refuses a batch with no rolls, a roll used twice and rolls heavier than what is free", () => {
    expect(drawsFromRolls([undefined], free, lots()).error).toMatch(/choose its rolls/);
    expect(drawsFromRolls([["a1"], ["a1"]], free, lots()).error).toMatch(/already in another batch/);
    expect(drawsFromRolls([["a1", "a2"]], free, new Map([["A", 100]])).error).toMatch(/more than is free/);
  });
});
