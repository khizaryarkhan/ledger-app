import { describe, it, expect } from "vitest";
import { shadeKey, shadeError, nearShades, parseShadeList, readShade, shadeFromForm } from "@/lib/dyeing/shades";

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
