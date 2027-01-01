import { describe, expect, it } from "vitest";
import { cmcDiff, compare, diffWords, labOf, likelyPair, readQtx, xyzOf, depthOf, familyOf, suggestFrom, unlikeColour, readingWords, curvePoints } from "@/lib/dyeing/colour-reading";
import { COLOURS } from "@/lib/dyeing/shades";
import { shadeTone } from "@/components/shade-name";

// Curves and X, Y, Z written by a Datacolor SF600 (published test files of the color4j project).
const PINK = "18.212408,18.599382,18.493675,18.410629,18.151512,17.575691,16.722080,15.740712,14.702967,13.760013,12.861615,12.112746,11.450596,10.965923,10.596536,10.398074,10.394653,10.593650,11.029016,11.728027,12.750763,14.067784,15.801454,18.032990,20.762903,23.944811,27.516090,31.185078,34.969078,38.717922,42.273384,45.566895,48.580486,50.336624,52.157593,";
const YELLOW = "5.999976,6.052487,5.980563,6.044385,6.104760,6.221539,6.391935,6.675936,7.165855,8.007646,9.429232,11.743855,16.105024,22.309351,32.350235,44.573124,55.834915,64.233795,69.463776,72.740128,74.882996,76.129028,76.880119,77.852509,79.128174,80.175400,80.854950,81.321457,81.706581,82.118462,82.498444,82.881973,83.246048,83.517433,83.753670,";
const std = (name: string, r: string, more = "") => `[STANDARD_DATA 0]\r\nSTD_NAME=${name}\r\nSTD_REFLPOINTS=${r.split(",").filter(Boolean).length},\r\nSTD_REFLINTERVAL=10,\r\nSTD_REFLLOW=360,\r\nSTD_VIEWING=LAV UVINC\r\nSTD_R=${r}\r\n${more}`;
const bat = (name: string, of: string, r: string, viewing = "LAV UVINC") => `[BATCH_DATA 0]\r\nSTD_NAME=${of}\r\nBAT_NAME=${name}\r\nBAT_REFLPOINTS=35,\r\nBAT_REFLINTERVAL=10,\r\nBAT_REFLLOW=360,\r\nBAT_VIEWING=${viewing}\r\nBAT_R=${r}\r\n`;
const times = (r: string, by: number) => r.split(",").filter(Boolean).map(v => Number(v) * by).join(",") + ",";

describe("colour worked out from a curve", () => {
  it.each([["deep pink", PINK, [18.197168, 14.932996, 14.745326]], ["bright yellow", YELLOW, [60.773808, 63.394058, 11.335156]]] as const)("agrees with the instrument on %s", (_n, r, own) => {
    const xyz = xyzOf(readQtx(std("a", r)).readings[0].r);
    own.forEach((v, i) => expect(Math.abs(xyz[i] - v)).toBeLessThan(0.1));
  });
  it("a perfect white is 100, 0, 0", () => { const w = labOf(Array(43).fill(100)); expect([w.L, w.a, w.b].map(v => Math.abs(Math.round(v * 1e6) / 1e6))).toEqual([100, 0, 0]); });
});

describe("CMC 2:1", () => {
  // Reference values of the colour-science library's own tests.
  it.each([[[48.99183622, -0.10561667, 400.65619925], [50.65907324, -0.1167191, 402.82235718], 0.899699975683419], [[100, 21.57210357, 272.2281935], [100, 426.67945353, 72.39590835], 172.70477129], [[100, 21.57210357, 272.2281935], [100, 74.05216981, 276.45318193], 20.59732717], [[100, 21.57210357, 272.2281935], [100, 8.32281957, -73.58297716], 121.71841479]])("%j against %j is %d", (s, p, de) => {
    const lab = ([L, a, b]: number[]) => ({ L, a, b });
    expect(cmcDiff(lab(s), lab(p)).de).toBeCloseTo(de, 6);
  });
  it("the same colour is zero, and the direction is said in words", () => {
    const a = { L: 40, a: 10, b: -20 };
    expect(cmcDiff(a, a).de).toBe(0); expect(diffWords(cmcDiff(a, a))).toBe("no visible direction");
    expect(diffWords(cmcDiff(a, { L: 41, a: 9, b: -21 }))).toBe("lighter, greener, bluer");
  });
});

describe("reading a QTX file", () => {
  it("compares the lab dip with the standard it names", () => {
    const { readings } = readQtx(std("Other", YELLOW) + std("Pink std", PINK) + bat("Dip 1A", "Pink std", times(PINK, 1.05)));
    const pair = likelyPair(readings), got = compare(readings, pair.standard, pair.sample)!;
    expect([got.standard, got.sample, got.sameSetup]).toEqual(["Pink std", "Dip 1A", true]);
    expect(got.diff.dL).toBeGreaterThan(0); expect(got.diff.de).toBeGreaterThan(0.3); expect(got.standardR).toHaveLength(43);
  });
  it("two files chosen together work whichever comes first", () => {
    const { readings } = readQtx([bat("Dip", "Pink std", PINK), std("Pink std", PINK)].join("\n"));
    expect(compare(readings, likelyPair(readings).standard, likelyPair(readings).sample)!.diff.de).toBe(0);
  });
  it("different instrument settings are said", () => {
    const { readings } = readQtx(std("S", PINK) + bat("D", "S", PINK, "SAV SCE")); expect(compare(readings, 0, 1)!.sameSetup).toBe(false);
  });
  it("what cannot be used is reported, not guessed at", () => {
    expect(readQtx("[STANDARD_DATA 0]\nSTD_NAME=X only\nSTD_REFLPOINTS=-1\nSTD_R=\nSTD_X=3,").skipped).toEqual(["X only: it holds no reflectance curve"]);
    expect(readQtx(std("Short", "1,2,3,")).readings).toHaveLength(0);
    expect(readQtx(std("Broken", PINK.replace("18.599382", "oops"))).readings).toHaveLength(0);
    expect(readQtx(std("Miscounted", PINK).replace("REFLPOINTS=35", "REFLPOINTS=31")).readings).toHaveLength(0);
    expect(readQtx("hello")).toEqual({ readings: [], skipped: [] });
  });
  it("a finer or shorter curve is brought to our steps", () => {
    const fine = Array(71).fill(50).join(",");   // 380 to 730 every 5 nm
    const { readings } = readQtx(std("Flat", fine).replace("INTERVAL=10", "INTERVAL=5").replace("LOW=360", "LOW=380"));
    expect(readings[0].r).toEqual(Array(43).fill(50));
  });
  it("one reading cannot be compared with itself", () => { const { readings } = readQtx(std("S", PINK)); expect(compare(readings, 0, 0)).toBeNull(); expect(compare(readings, 0, -1)).toBeNull(); });
});

describe("what a file suggests for the colour card", () => {
  /** The plain colours as drawn on our own screens: what we call navy must be read as navy. */
  const lab = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255).map(v => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    const f = (t: number) => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116);
    const x = f((0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.9505), y = f(0.2126 * r + 0.7152 * g + 0.0722 * b), z = f((0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.089);
    return { L: 116 * y - 16, a: 500 * (x - y), b: 200 * (y - z) };
  };
  it("names the basic colour we would draw it with", () => {
    const wrong = COLOURS.flatMap(c => ["medium", "dark"].map(d => [c, d, familyOf(lab(shadeTone(c, d)!))])).filter(([c, , got]) => c !== got);
    expect(wrong).toEqual([]);
  });
  const flat = (v: number) => Array(43).fill(v);
  it("reads depth from how much light the cloth takes up", () => {
    expect([60, 15, 4, 1.8].map(v => depthOf(flat(v)))).toEqual(["light", "medium", "dark", "extra dark"]);
  });
  it("calls cloth that sends back more light than it gets fluorescent, but not a brightened white", () => {
    const glow = flat(10).map((v, i) => (i >= 20 && i < 26 ? 130 : v));
    expect(suggestFrom({ r: glow, lab: { L: 80, a: -60, b: 70 } }).fluorescent).toBe(true);
    expect(suggestFrom({ r: flat(95).map((v, i) => (i === 8 ? 120 : v)), lab: { L: 95, a: 2, b: -8 } })).toEqual({ colour: "white", depth: "light", fluorescent: false });
  });
});

describe("a reading in words", () => {
  it("says which way a colour leans", () => {
    const text = (L: number, a: number, b: number) => readingWords({ L, a, b }).map(x => x.text);
    expect(text(55.4, 50, 61)).toEqual(["55 of 100 (0 is black)", "79, vivid", "50 towards red", "61 towards yellow"]);
    expect(text(30, 0.4, -20)).toEqual(["30 of 100 (0 is black)", "20, soft", "neither", "20 towards blue"]);
  });
  it("shows only the light the eye sees", () => {
    const p = curvePoints(Array.from({ length: 43 }, (_, i) => i));
    expect([p.length, p[0].nm, p[0].hue, p.at(-1)!.nm, p.at(-1)!.hue]).toEqual([31, 400, "violet", 700, "red"]);
  });
});

describe("a file for another colour", () => {
  it("is questioned only when the two can hardly be the same", () => {
    expect([unlikeColour("blue", "orange"), unlikeColour("navy", "red"), unlikeColour("white", "black")]).toEqual([true, true, true]);
    expect([unlikeColour("blue", "navy"), unlikeColour("blue", "blue"), unlikeColour("red", "pink"), unlikeColour(null, "orange"), unlikeColour("blue", null)]).toEqual([false, false, false, false, false]);
  });
  it("is the same question both ways round", () => {
    for (const a of COLOURS) for (const b of COLOURS) expect(unlikeColour(a, b), `${a} ${b}`).toBe(unlikeColour(b, a));
  });
});
