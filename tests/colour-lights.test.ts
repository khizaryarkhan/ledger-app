import { describe, expect, it } from "vitest";
import { LIGHT_WEIGHTS } from "@/lib/dyeing/light-tables";
import { changesUnder, labUnder, underLights, COMPARED, type LightDiff } from "@/lib/dyeing/lights";
import { labOf } from "@/lib/dyeing/colour-reading";

const flat = (v: number) => Array<number>(43).fill(v);
/** A grey whose curve waves: seen alike in one light and not in another. */
const waved = (by: number) => flat(30).map((v, i) => v + by * Math.sin(i * 1.1));

describe("the light tables", () => {
  // White points of the 10 degree observer published by the CIE.
  it.each([["TL84", 0.38541, 0.37123], ["CWF", 0.37925, 0.36733], ["A", 0.45117, 0.40594]] as const)("%s has the published white", (light, x, y) => {
    const t = LIGHT_WEIGHTS[light].map(r => r.reduce((a, b) => a + b, 0)), s = t[0] + t[1] + t[2];
    expect(LIGHT_WEIGHTS[light].map(r => r.length)).toEqual([43, 43, 43]);
    expect(Math.abs(t[1] - 100)).toBeLessThan(0.01);
    expect(Math.abs(t[0] / s - x)).toBeLessThan(0.0005); expect(Math.abs(t[1] / s - y)).toBeLessThan(0.0005);
  });
  it("a perfect white is white under every light, and a red is red", () => {
    const red = flat(5).map((v, i) => (i >= 24 ? 70 : v));
    for (const { key } of COMPARED) {
      const w = labUnder(flat(100), key);
      expect([w.L, w.a, w.b].map(v => Math.abs(Math.round(v * 1000) / 1000)), key).toEqual([100, 0, 0]);
      expect(labUnder(red, key).a, key).toBeGreaterThan(30);
    }
    expect(labUnder(red, "D65")).toEqual(labOf(red));
  });
});

describe("a lab dip under each light", () => {
  it("the same curve is the same colour everywhere, and another curve is not always", () => {
    expect(underLights(flat(30), flat(30)).map(l => l.de)).toEqual([0, 0, 0, 0]);
    const d = underLights(flat(30), waved(6)).map(l => l.de);
    expect(Math.max(...d) - Math.min(...d)).toBeGreaterThan(0.5);
  });
  it("says nothing without both curves", () => { expect(underLights(undefined, flat(1))).toEqual([]); expect(underLights(flat(1), [1, 2])).toEqual([]); });
  it("warns only when daylight is good and another light is not, by the buyer's own limit", () => {
    const l = (day: number, shop: number): LightDiff[] => [{ key: "D65", de: day, words: "" }, { key: "TL84", de: shop, words: "" }];
    expect(changesUnder(l(0.5, 1.4), null).map(x => x.key)).toEqual(["TL84"]);
    expect(changesUnder(l(0.5, 1.4), 1.5)).toEqual([]);
    expect(changesUnder(l(0.5, 0.9), 0.8).map(x => x.key)).toEqual(["TL84"]);
    expect(changesUnder(l(1.6, 2.4), null)).toEqual([]);
    expect(changesUnder([], null)).toEqual([]);
  });
});
