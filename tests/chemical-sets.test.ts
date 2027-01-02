import { describe, expect, it } from "vitest";
import { bandLabel, bandOf, linesFor, readSet, setFor } from "@/lib/dyeing/chemical-sets";

const SALT = "11111111-1111-4111-8111-111111111111", SODA = "22222222-2222-4222-8222-222222222222", WET = "33333333-3333-4333-8333-333333333333";
const raw = { name: " Reactive  on cotton ", process: "Reactive", ratio: "20", limits: ["1", "3"], lines: [{ itemId: SALT, unit: "g", amounts: ["40", "60", "80"] }, { itemId: SODA, unit: "g", amounts: ["10", "15", "20"] }, { itemId: WET, unit: "%", amounts: ["", "0", "1"] }, { itemId: "", unit: "g", amounts: ["", "", ""] }] };
const good = () => { const r = readSet(raw); if ("error" in r) throw new Error(r.error); return r.set; };
const err = (p: object) => { const r = readSet({ ...raw, ...p }, id => (id === SALT ? "Salt" : undefined)); return "error" in r ? r.error : ""; };

describe("a standard chemical set", () => {
  it("is read as typed: an empty line is left out, an empty or zero amount means not used", () => {
    expect(good()).toMatchObject({ name: "Reactive on cotton", process: "Reactive", ratio: 20, limits: [1, 3] });
    expect(good().lines).toHaveLength(3);
    expect(good().lines[2].amounts).toEqual([null, null, 1]);
  });
  it("the end of a column belongs to it", () => expect([0.01, 1, 1.0001, 3, 3.5, 90].map(x => bandOf([1, 3], x))).toEqual([0, 0, 1, 1, 2, 2]));
  it("gives the chemicals for the total dye, and nothing before a dye is typed", () => {
    expect(linesFor(good(), 0)).toEqual([]);
    expect(linesFor(good(), 2).map(l => l.amount)).toEqual([60, 15]);
    expect(linesFor(good(), 6.5)).toEqual([{ itemId: SALT, basis: "per_litre", amount: 80, unit: "g" }, { itemId: SODA, basis: "per_litre", amount: 20, unit: "g" }, { itemId: WET, basis: "pct_weight", amount: 1, unit: null }]);
  });
  it("names its columns", () => { expect([0, 1, 2].map(i => bandLabel([1, 3], i))).toEqual(["Up to 1%", "Up to 3%", "Over 3%"]); expect(bandLabel([], 0)).toBe("Any amount"); });
  it("says what is wrong", () => {
    expect(err({ name: " " })).toMatch(/name/);
    expect(err({ process: "Magic" })).toMatch(/from the list/);
    expect(err({ limits: ["3", "1"] })).toMatch(/rise/);
    expect(err({ limits: ["1", ""] })).toMatch(/Give each column/);
    expect(err({ limits: [1, 2, 3, 4, 5, 6] })).toMatch(/too many columns/);
    expect(err({ lines: [] })).toMatch(/at least one chemical/);
    expect(err({ lines: [raw.lines[0], raw.lines[0]] })).toBe("Salt is on the list twice.");
    expect(err({ lines: [{ itemId: SALT, unit: "g", amounts: ["", "", ""] }] })).toBe("Salt: type how much.");
    expect(err({ lines: [{ itemId: SALT, unit: "g", amounts: ["x", "1", "1"] }] })).toMatch(/does not look right/);
    expect(err({ lines: [{ itemId: "", unit: "g", amounts: ["4", "", ""] }] })).toMatch(/Choose the chemical/);
  });
  it("is chosen only when there is no doubt", () => {
    const one = [{ process: "Reactive", n: 1 }, { process: "Disperse", n: 2 }, { process: null, n: 3 }];
    expect(setFor(one, ["Reactive"])?.n).toBe(1);
    expect(setFor([...one, { process: "Reactive", n: 4 }], ["Reactive"])).toBeNull();
    expect(setFor(one, ["Reactive", "Disperse"])).toBeNull();
    expect(setFor(one, null)).toBeNull();
  });
});
