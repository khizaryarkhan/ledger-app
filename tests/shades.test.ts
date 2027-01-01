import { describe, it, expect } from "vitest";
import { colourRef, depthFits, pantoneTyped, sameNumber, shadeKey, shadeError, nearShades, parseShadeList, readShade, shadeFromForm } from "@/lib/dyeing/shades";
import { needsCleanDown, runsDepth, suggestOrder } from "@/lib/dyeing/preflight";
import { pickRule, type RateRule } from "@/lib/dyeing/rates";

describe("shade records", () => {
  it("treats capitals and spaces as the same name", () => {
    expect(shadeKey("  Camp Fire  Smoke ")).toBe(shadeKey("campfiresmoke"));
  });

  it("needs a name and a depth", () => {
    expect(shadeError(readShade({ name: "", depth: "light" }))).toMatch(/name/i);
    expect(shadeError(readShade({ name: "Navy", depth: "" }))).toMatch(/depth/i);
    expect(shadeError(readShade({ name: "Navy", depth: "Dark" }))).toBeNull();
  });

  it("checks the Pantone code shape and suffix", () => {
    expect(shadeError(readShade({ name: "Navy", depth: "dark", pantoneCode: "19-4024", pantoneSuffix: "tcx" }))).toBeNull();
    expect(shadeError(readShade({ name: "Navy", depth: "dark", pantoneCode: "194024" }))).toMatch(/NN-NNNN/);
    expect(shadeError(readShade({ name: "Navy", depth: "dark", pantoneCode: "19-4024", pantoneSuffix: "ABC" }))).toMatch(/TCX/);
  });

  it("asks about near spellings but not different colours", () => {
    const all = [{ name: "Camp Fire Smoke" }, { name: "Navy" }];
    expect(nearShades("Camphire Smoke", all).map(s => s.name)).toEqual(["Camp Fire Smoke"]);
    expect(nearShades("camp fire smoke", all)).toEqual([]);   // the same name is refused, not asked about
    expect(nearShades("Red", all)).toEqual([]);
  });

  it("reads rows pasted from a spreadsheet", () => {
    const r = parseShadeList("Name\tDepth\tCode\tSuffix\nNavy\tdark\t19-4024\tTCX\nSky\tL\n\nBad\tpurple\nnavy\tdark");
    expect(r.rows.map(x => [x.line, x.shade.name, x.shade.depth, x.shade.pantoneCode, x.shade.pantoneSuffix]))
      .toEqual([[2, "Navy", "dark", "19-4024", "TCX"], [3, "Sky", "light", null, null]]);
    expect(r.problems.map(p => p.line)).toEqual([5, 6]);
  });

  it("keeps the colour apart from the shade name, and it may be left out", () => {
    expect(readShade({ name: "Midnight Navy", colour: " Navy ", depth: "dark" })).toMatchObject({ name: "Midnight Navy", colour: "navy" });
    expect(shadeError(readShade({ name: "Midnight Navy", depth: "dark" }))).toBeNull();
    expect(shadeError(readShade({ name: "X", colour: "midnight", depth: "dark" }))).toMatch(/colour from the list/);
    expect(parseShadeList("Midnight,dark,,,,,Navy").rows[0].shade.colour).toBe("navy");
  });
});

describe("the new shade form", () => {
  const form = { name: "Dress Blues", colour: "navy", depth: "dark", standard: "pantone", number: "19-4024", suffix: "TCX", lightSource: "D65" };
  const read = (p: Partial<typeof form>) => shadeFromForm({ ...form, ...p }) as any;

  it("asks one standard and one number, and stores them where they belong", () => {
    expect(read({}).shade).toMatchObject({ matchAgainst: "pantone", pantoneCode: "19-4024", pantoneSuffix: "TCX", colorRef: null, lightSource: "D65" });
    expect(read({ standard: "coloro", number: "130-20-15" }).shade).toMatchObject({ matchAgainst: "coloro", pantoneCode: null, pantoneSuffix: null, colorRef: "130-20-15" });
  });
  it("understands a Pantone number typed whole", () => {
    expect(read({ number: "Pantone 19-4024 TPG" }).shade).toMatchObject({ pantoneCode: "19-4024", pantoneSuffix: "TPG" });
    expect(read({ number: "19-4024TCX" }).error).toMatch(/NN-NNNN/);
  });
  it("needs a number only where the standard has one", () => {
    expect(read({ number: "" }).error).toMatch(/Pantone number/);
    expect(read({ standard: "swatch", number: "" }).shade.colorRef).toBeNull();
  });
  it("needs the plain colour, and a light from the list", () => {
    expect(read({ colour: "" }).error).toMatch(/colour/i);
    expect(shadeError(readShade({ name: "X", depth: "dark", lightSource: "D99" }))).toMatch(/light/);
  });
});

describe("the colour card", () => {
  const ok = { name: "X", depth: "dark", lightSource: "D65" };
  it("takes a second light that is another one, after the first", () => {
    expect(shadeError(readShade({ ...ok, lightSource2: "tl84" }))).toBeNull();
    expect(shadeError(readShade({ ...ok, lightSource2: "D65" }))).toMatch(/another/);
    expect(shadeError(readShade({ ...ok, lightSource: "", lightSource2: "D65" }))).toMatch(/first light/);
  });
  it("says fluorescent wherever the colour number is said", () => {
    expect(colourRef({ pantoneCode: "13-0630", pantoneSuffix: "TN", fluorescent: true })).toBe("Pantone 13-0630 TN · fluorescent");
    expect(colourRef({ matchAgainst: "swatch", fluorescent: true })).toBe("Customer's swatch · fluorescent");
    expect(colourRef({ pantoneCode: "13-0630" })).toBe("Pantone 13-0630");
  });
  it("finds a number the customer already has, but not the same number on another card", () => {
    const all = [{ name: "Dress Blues", pantoneCode: "19-4024", pantoneSuffix: "TCX", matchAgainst: "pantone", colorRef: null }, { name: "C", pantoneCode: null, pantoneSuffix: null, matchAgainst: "coloro", colorRef: "130-20-15" }];
    const find = (n: object) => sameNumber({ pantoneCode: null, pantoneSuffix: null, matchAgainst: null, colorRef: null, ...n }, all).map(x => x.name);
    expect(find({ pantoneCode: "19-4024" })).toEqual(["Dress Blues"]);
    expect(find({ pantoneCode: "19-4024", pantoneSuffix: "TPG" })).toEqual([]);
    expect(find({ matchAgainst: "coloro", colorRef: "130-20-15 " })).toEqual(["C"]);
    expect(find({ matchAgainst: "swatch" })).toEqual([]);
  });
  it("reads the card letters typed with a number", () => {
    expect(pantoneTyped("Pantone 19-4024 tcx")).toEqual({ code: "19-4024", letters: "TCX" });
    expect(pantoneTyped("19-4024")).toEqual({ code: "19-4024", letters: null });
  });
});

describe("extra dark", () => {
  const rule = (id: string, depth: string | null, rate: number): RateRule => ({ id, partyId: null, goodsItemId: null, serviceItemId: "s", basis: "qty_out", rate, minCharge: null, depth });
  const price = (rules: RateRule[], depth: string) => pickRule(rules, null, null, { colour: "black", depth, processes: null })?.id;
  it("costs what dark costs until it has its own price", () => {
    const all = [rule("any", null, 2), rule("dark", "dark", 4)];
    expect(price(all, "extra dark")).toBe("dark");
    expect(price([...all, rule("extra", "extra dark", 3)], "extra dark")).toBe("extra");
    expect(price([...all, rule("extra", "extra dark", 9)], "dark")).toBe("dark");
  });
  it("runs on a machine kept for dark, last of the day, and is cleaned out before anything lighter", () => {
    expect(runsDepth(["dark"], "extra dark")).toBe(true);
    expect(runsDepth(["light", "medium"], "extra dark")).toBe(false);
    expect(runsDepth(["extra dark"], "dark")).toBe(false);
    expect(suggestOrder(["extra dark", null, "light", "dark"].map(depth => ({ depth, due: null }))).map(x => x.depth)).toEqual(["light", "dark", "extra dark", null]);
    expect(needsCleanDown("extra dark", "dark")).toBe(true);
    expect(needsCleanDown("dark", "extra dark")).toBe(false);
    expect(depthFits("extra dark", "dark")).toBe(false);
  });
  it("can be pasted from a spreadsheet", () => expect(parseShadeList("Jet,extra dark").rows[0].shade.depth).toBe("extra dark"));
});
