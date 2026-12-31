import { describe, expect, it } from "vitest";
import { fabricFit, matchColours, sameNumber, whyMatched, type Remembered, type Wanted } from "@/lib/dyeing/colour-memory";

const CO = [{ fibre: "Cotton", pct: 100 }], PES = [{ fibre: "Polyester", pct: 100 }];
const navy = { L: 20, a: 1, b: -15 };
const base: Wanted = { partyId: "A", shadeId: "s1", itemId: "jersey", fibres: CO, colour: "navy", depth: "dark", number: { standard: "pantone", code: "19-4024" }, lab: navy, viewing: "SCI" };
const old = (key: string, p: Partial<Remembered> = {}): Remembered => ({ partyId: "B", shadeId: `x${key}`, itemId: "other", fibres: CO, colour: "red", depth: "light", number: null, lab: null, viewing: null, key, formulaId: `f${key}`, on: "2026-01-01", ...p });
const kinds = (w: Wanted, m: Remembered[]) => matchColours(w, m).map(x => `${x.entry.key}:${x.kind}`);

describe("which fabrics dye alike", () => {
  const fit = (a: any, b: any) => fabricFit({ itemId: "1", fibres: a }, { itemId: "2", fibres: b });
  it("leaves elastane out", () => expect(fit([{ fibre: "Cotton", pct: 95 }, { fibre: "Elastane", pct: 5 }], CO)).toBe("alike"));
  it("keeps cotton and polyester apart", () => expect(fit(CO, PES)).toBe("other"));
  it("looks at the shares of a blend", () => {
    const cvc = (c: number | null) => [{ fibre: "Cotton", pct: c }, { fibre: "Polyester", pct: c === null ? null : 100 - c }];
    expect(fit(cvc(60), cvc(65))).toBe("alike");
    expect(fit(cvc(60), cvc(35))).toBe("other");
    expect(fit(cvc(null), cvc(60))).toBe("unknown");
  });
  it("does not guess when the fibres are not on record", () => expect(fit(null, CO)).toBe("unknown"));
});

describe("the same colour number", () => {
  it("means one colour to everybody for a public standard, whatever the spacing", () => expect(sameNumber(base, old("1", { number: { standard: "pantone", code: "19 4024" } }))).toBe(true));
  it("means it only within one customer for the customer's own number", () => {
    const own = { standard: "buyer", code: "77" };
    expect(sameNumber({ ...base, number: own }, old("1", { number: own }))).toBe(false);
    expect(sameNumber({ ...base, number: own }, old("1", { number: own, partyId: "A" }))).toBe(true);
  });
  it("is not matched on an empty number", () => expect(sameNumber({ ...base, number: { standard: "pantone", code: "" } }, old("1", { number: { standard: "pantone", code: "" } }))).toBe(false));
});

describe("what comes first", () => {
  it("done before, then readings by nearness, then numbers, then words", () => {
    const m = [
      old("words", { colour: "navy", depth: "dark" }),
      old("number", { number: base.number }),
      old("near", { lab: { L: 21.5, a: 1, b: -15 } }),
      old("nearest", { lab: { L: 20.1, a: 1, b: -15 } }),
      old("done", { partyId: "A", shadeId: "s1", itemId: "jersey" }),
      old("nothing"),
    ];
    expect(kinds(base, m)).toEqual(["done:done", "nearest:reading", "near:reading", "number:number", "words:family"]);
  });
  it("believes a reading over words", () => expect(kinds(base, [old("1", { colour: "navy", depth: "dark", lab: { L: 45, a: 5, b: -30 } })])).toEqual([]));
  it("doubts a number that reads as another colour", () => {
    const [x] = matchColours(base, [old("1", { number: base.number, lab: { L: 45, a: 5, b: -30 } })]);
    expect(x.kind).toBe("number");
    expect(whyMatched(x)).toMatch(/reads differently/);
  });
  it("never offers another fibre as more than a guide, however near it reads", () => {
    expect(kinds(base, [old("1", { fibres: PES, lab: navy })])).toEqual([]);
    expect(kinds(base, [old("1", { fibres: PES, lab: navy, number: base.number })])).toEqual(["1:guide"]);
  });
  it("says which way the old colour lies from the one wanted", () => {
    const [x] = matchColours(base, [old("1", { lab: { L: 18.5, a: 1, b: -15 } })]);
    expect(x.words).toBe("darker");
  });
  it("says when the instrument was set up differently", () => {
    expect(matchColours(base, [old("1", { lab: navy, viewing: "SCE" })])[0].otherSetup).toBe(true);
    expect(matchColours(base, [old("1", { lab: navy, viewing: "sci" })])[0].otherSetup).toBe(false);
  });
  it("works with no reading and no fabric at all", () => expect(kinds({ ...base, shadeId: null, itemId: null, fibres: null, number: null, lab: null }, [old("1", { colour: "navy", depth: "dark" })])).toEqual(["1:family"]));
  it("doubts its own name too, when that reads as another colour", () => {
    const m = [old("far", { partyId: "A", shadeId: "s1", lab: { L: 45, a: 5, b: -30 } }), old("near", { lab: { L: 22.5, a: 1, b: -15 } })];
    expect(kinds(base, m)).toEqual(["near:reading", "far:shade"]);
    expect(whyMatched(matchColours(base, m)[1])).toMatch(/reads differently/);
  });
  it("puts what was withdrawn or never came right below everything that worked", () => {
    expect(kinds(base, [old("bad", { partyId: "A", shadeId: "s1", itemId: "jersey", doubtful: true }), old("words", { colour: "navy", depth: "dark" })])).toEqual(["words:family", "bad:done"]);
  });
  it("keeps another fibre last, even below what was withdrawn", () => {
    expect(kinds(base, [old("pes", { fibres: PES, number: base.number }), old("withdrawn", { lab: navy, doubtful: true })])).toEqual(["withdrawn:reading", "pes:guide"]);
  });
  it("offers one shade and formula once, on the nearer fabric", () => {
    const both = { shadeId: "s9", formulaId: "f9", lab: navy };
    expect(kinds({ ...base, shadeId: null }, [old("rib", { ...both, on: "2026-05-01" }), old("body", { ...both, itemId: "jersey" })])).toEqual(["body:reading"]);
  });
  it("keeps the list short", () => expect(matchColours(base, Array.from({ length: 30 }, (_, i) => old(String(i), { number: base.number })))).toHaveLength(8));
});
