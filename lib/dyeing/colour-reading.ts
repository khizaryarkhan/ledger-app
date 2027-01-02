/**
 * Colour readings from a spectrophotometer (pure): reads the QTX text file Datacolor and others export, and says how far a lab dip is from
 * its standard. A QTX file holds readings, never a recipe. The person judges the swatch; these figures only help.
 *
 * Colour is worked out for daylight (CIE D65) and the 10 degree observer, and the difference is CMC 2:1, the textile measure of ISO 105-J03.
 * Checked against the X, Y, Z a Datacolor SF600 wrote in its own files (tests/colour-reading.test.ts).
 */

import { infoOf, type FileInfo } from "@/lib/dyeing/qtx-file";
import type { COLOURS, Depth } from "@/lib/dyeing/shades";

export type Reading = { kind: "standard" | "sample"; name: string; standardName: string | null; viewing: string | null; r: number[]; info: FileInfo };
export type Lab = { L: number; a: number; b: number };
export type ColourDiff = { de: number; dL: number; da: number; db: number; dC: number; dH: number };
/** What is kept with a lab dip. `r` is reflectance in % at 360, 370 ... 780 nm. */
export type DipReading = { standard: string; sample: string; viewing: string | null; sameSetup: boolean; diff: ColourDiff; standardLab: Lab; sampleLab: Lab; standardR: number[]; sampleR: number[]; /** 0203. Not on readings kept before it. */ standardInfo?: FileInfo; sampleInfo?: FileInfo };

const FROM = 360, STEP = 10, COUNT = 43;
// CIE 1964 observer and CIE D65, every 10 nm from 360 to 780.
const X = [0, 0.000006, 0.00016, 0.002362, 0.01911, 0.084736, 0.204492, 0.314679, 0.383734, 0.370702, 0.302273, 0.195618, 0.080507, 0.016172, 0.003816, 0.037465, 0.117749, 0.236491, 0.376772, 0.529826, 0.705224, 0.878655, 1.01416, 1.11852, 1.12399, 1.03048, 0.856297, 0.647467, 0.431567, 0.268329, 0.152568, 0.081261, 0.040851, 0.019941, 0.009577, 0.004553, 0.002175, 0.001045, 0.000508, 0.000251, 0.000126, 0.000065, 0.000033];
const Y = [0, 0.000001, 0.000017, 0.000253, 0.002004, 0.008756, 0.021391, 0.038676, 0.062077, 0.089456, 0.128201, 0.18519, 0.253589, 0.339133, 0.460777, 0.606741, 0.761757, 0.875211, 0.961988, 0.991761, 0.99734, 0.955552, 0.868934, 0.777405, 0.658341, 0.527963, 0.398057, 0.283493, 0.179828, 0.107633, 0.060281, 0.0318, 0.015905, 0.007749, 0.003718, 0.001768, 0.000846, 0.000407, 0.000199, 0.000098, 0.00005, 0.000025, 0.000013];
const Z = [0.000001, 0.000026, 0.000705, 0.010482, 0.086011, 0.389366, 0.972542, 1.55348, 1.96728, 1.9948, 1.74537, 1.31756, 0.772125, 0.415254, 0.218502, 0.112044, 0.060709, 0.030451, 0.013676, 0.003988, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
const D65 = [46.6383, 52.0891, 49.9755, 54.6482, 82.7549, 91.486, 93.4318, 86.6823, 104.865, 117.008, 117.812, 114.861, 115.923, 108.811, 109.354, 107.802, 104.79, 107.689, 104.405, 104.046, 100, 96.3342, 95.788, 88.6856, 90.0062, 89.5991, 87.6987, 83.2886, 83.6992, 80.0268, 80.2146, 82.2778, 78.2842, 69.7213, 71.6091, 74.349, 61.604, 69.8856, 75.087, 63.5927, 46.4182, 66.8054, 63.3828];

const sum = (f: (i: number) => number) => { let s = 0; for (let i = 0; i < COUNT; i++) s += f(i); return s; };
const K = 100 / sum(i => Y[i] * D65[i]);
const WHITE = [X, Y, Z].map(m => K * sum(i => m[i] * D65[i]));

/** X, Y, Z of a reflectance curve (percent, 360 to 780 nm). */
export const xyzOf = (r: number[]) => [X, Y, Z].map(m => K * sum(i => m[i] * D65[i] * r[i] / 100));

export const labOf = (r: number[]): Lab => labFrom(xyzOf(r), WHITE);
/** L, a, b of X, Y, Z against the white of the light they were worked out for. */
export function labFrom(xyz: number[], white: number[]): Lab {
  const f = (t: number) => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116);
  const [x, y, z] = xyz.map((v, i) => f(v / white[i]));
  return { L: 116 * y - 16, a: 500 * (x - y), b: 200 * (y - z) };
}

/** A measured colour as a screen can show it nearest. For finding a colour by eye: never to match a swatch by. */
export function screenColour({ L, a, b }: Lab): string {
  const fy = (L + 16) / 116, back = (t: number) => (t ** 3 > 216 / 24389 ? t ** 3 : (116 * t - 16) * 27 / 24389);
  // Against the white of the screen, so that a white cloth is shown white.
  const x = back(fy + a / 500) * 0.95047, y = back(fy), z = back(fy - b / 200) * 1.08883;
  const rgb = [3.2406 * x - 1.5372 * y - 0.4986 * z, -0.9689 * x + 1.8758 * y + 0.0415 * z, 0.0557 * x - 0.204 * y + 1.057 * z];
  return `#${rgb.map(v => { const c = Math.min(Math.max(v, 0), 1); return Math.round(255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055)).toString(16).padStart(2, "0"); }).join("")}`;
}

/** Difference of a sample from its standard, CMC with l = 2 and c = 1. Not symmetric: the standard sets the tolerance. */
export function cmcDiff(std: Lab, smp: Lab): ColourDiff {
  const rad = (d: number) => d * Math.PI / 180;
  const dL = smp.L - std.L, da = smp.a - std.a, db = smp.b - std.b, C = Math.hypot(std.a, std.b), dC = Math.hypot(smp.a, smp.b) - C;
  // Which way the hue moved: positive is anticlockwise (red towards yellow).
  const dH = Math.sqrt(Math.max(0, da * da + db * db - dC * dC)) * (std.a * smp.b - std.b * smp.a < 0 ? -1 : 1);
  const h = (Math.atan2(std.b, std.a) * 180 / Math.PI + 360) % 360;
  const SL = std.L < 16 ? 0.511 : 0.040975 * std.L / (1 + 0.01765 * std.L), SC = 0.0638 * C / (1 + 0.0131 * C) + 0.638;
  const F = Math.sqrt(C ** 4 / (C ** 4 + 1900)), T = h >= 164 && h <= 345 ? 0.56 + Math.abs(0.2 * Math.cos(rad(h + 168))) : 0.36 + Math.abs(0.4 * Math.cos(rad(h + 35)));
  return { de: Math.hypot(dL / (2 * SL), dC / SC, dH / (SC * (F * T + 1 - F))), dL, da, db, dC, dH };
}

/** The difference in the words a lab uses. A step too small to see is not said. */
export function diffWords(d: Pick<ColourDiff, "dL" | "da" | "db">): string {
  const SEEN = 0.2, say = (v: number, up: string, down: string) => (Math.abs(v) < SEEN ? "" : v > 0 ? up : down);
  return [say(d.dL, "lighter", "darker"), say(d.da, "redder", "greener"), say(d.db, "yellower", "bluer")].filter(Boolean).join(", ") || "no visible direction";
}

/** The curve on our own 10 nm steps. Outside the measured range the nearest value is used, as the instruments' own software does. */
function onSteps(values: number[], low: number, step: number): number[] {
  return Array.from({ length: COUNT }, (_, i) => {
    const at = (FROM + i * STEP - low) / step, a = Math.min(Math.max(Math.floor(at), 0), values.length - 1), b = Math.min(a + 1, values.length - 1);
    return values[a] + (values[b] - values[a]) * Math.min(Math.max(at - a, 0), 1);
  });
}

/** Every reading in one or more QTX files put one after the other. A section that cannot be used is reported, never guessed at. */
export function readQtx(text: string): { readings: Reading[]; skipped: string[] } {
  const readings: Reading[] = [], skipped: string[] = [];
  for (const block of text.replace(/^\uFEFF/, "").split(/^(?=\s*\[)/m)) {
    const head = /^\s*\[(STANDARD|BATCH)_DATA/i.exec(block);
    if (!head) continue;
    const p = head[1].toUpperCase() === "STANDARD" ? "STD" : "BAT";
    const get = (key: string) => {
      const line = block.split(/\r?\n/).find(l => l.slice(0, key.length + 1).toUpperCase() === `${key}=`);
      return line ? line.slice(key.length + 1).trim().replace(/,$/, "").trim() : "";
    };
    const name = get(`${p}_NAME`).slice(0, 120) || "Unnamed", viewing = get(`${p}_VIEWING`).slice(0, 80) || null;
    const list = get(`${p}_R`), r = list ? list.split(",").map(v => (v.trim() ? Number(v) : NaN)) : [], low = Number(get(`${p}_REFLLOW`)), step = Number(get(`${p}_REFLINTERVAL`));
    if (!r.length) { skipped.push(`${name}: it holds no reflectance curve`); continue; }
    const high = low + step * (r.length - 1);
    if (!(step >= 1 && step <= 20) || !(low >= 300 && low <= 400) || !(high >= 700 && high <= 1100) || r.some(v => !(v >= 0 && v <= 200)) || (get(`${p}_REFLPOINTS`) && Number(get(`${p}_REFLPOINTS`)) !== r.length)) {
      skipped.push(`${name}: its curve is not a complete one from 400 to 700 nm`); continue;
    }
    readings.push({ kind: p === "STD" ? "standard" : "sample", name, standardName: p === "BAT" ? get("STD_NAME").slice(0, 120) || null : null, viewing, r: onSteps(r, low, step), info: infoOf(field => get(`${p}_${field}`)) });
  }
  return { readings, skipped };
}

const round = (n: number, d: number) => Math.round(n * 10 ** d) / 10 ** d;
const roundAll = <T extends Record<string, number>>(o: T, d: number) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, round(v, d)])) as T;

/** Compare two readings of a file. `standard` and `sample` are their places in the list. */
export function compare(readings: Reading[], standard: number, sample: number): DipReading | null {
  const s = readings[standard], p = readings[sample];
  if (!s || !p || standard === sample) return null;
  const a = labOf(s.r), b = labOf(p.r);
  return {
    standard: s.name, sample: p.name, viewing: p.viewing, sameSetup: (s.viewing ?? "").toLowerCase() === (p.viewing ?? "").toLowerCase(),
    diff: roundAll(cmcDiff(a, b), 2), standardLab: roundAll(a, 2), sampleLab: roundAll(b, 2), standardR: s.r.map(v => round(v, 4)), sampleR: p.r.map(v => round(v, 4)), standardInfo: s.info, sampleInfo: p.info,
  };
}

/** The reading of the colour a customer asks for, kept with its sample before anything is dyed. */
export type SwatchReading = { name: string; viewing: string | null; lab: Lab; r: number[]; /** 0203. Not on readings kept before it. */ info?: FileInfo };
export function swatchOf(readings: Reading[], at: number): SwatchReading | null {
  const x = readings[at];
  return x ? { name: x.name, viewing: x.viewing, lab: roundAll(labOf(x.r), 2), r: x.r.map(v => round(v, 4)), info: x.info } : null;
}
/** The one reading a file of a swatch most likely means: its first standard, else its first reading. */
export const likelySwatch = (readings: Reading[]) => Math.max(readings.findIndex(r => r.kind === "standard"), readings.length ? 0 : -1);

/** The pair a file most likely means: its last sample, against the standard that sample names, else the first standard. */
export function likelyPair(readings: Reading[]): { standard: number; sample: number } {
  let sample = -1;
  readings.forEach((r, i) => { if (r.kind === "sample") sample = i; });
  const named = sample >= 0 ? readings.findIndex(r => r.kind === "standard" && r.name === readings[sample].standardName) : -1;
  return { standard: named >= 0 ? named : readings.findIndex(r => r.kind === "standard"), sample };
}
export const QTX_MAX = 2_000_000;

/** The nearest basic colour to a reading. A suggestion for a person to confirm: where pink ends and red begins is a matter of words. */
export function familyOf({ L, a, b }: Lab): (typeof COLOURS)[number] {
  const C = Math.hypot(a, b), h = (Math.atan2(b, a) * 180 / Math.PI + 360) % 360;
  if (L > 90 && C < 9) return "white";
  if (L < 20 && C < 7) return "black";
  if (C < 6) return L < 27 ? "black" : L > 88 ? "white" : "grey";
  if (h >= 235 && h < 298 && L < 32) return "navy";
  if (h >= 30 && h < 108 && L >= 58 && C < 34) return "beige";
  if (h >= 40 && h < 95 && L < 58 && C < 48) return "brown";
  if (h < 42 || h >= 340) return (h < 20 || h >= 340) && L >= 40 ? "pink" : L >= 72 ? "pink" : "red";
  if (h < 74) return "orange";
  if (h < 105) return "yellow";
  if (h < 185) return "green";
  if (h < 235) return "turquoise";
  return h < 298 ? "blue" : "purple";
}
/** The measured figures in words a person can follow. Below this a figure is not visibly one way or the other. */
const NEUTRAL = 1;
const way = (v: number, up: string, down: string) => (Math.abs(v) < NEUTRAL ? "neither" : `${Math.abs(Math.round(v))} towards ${v > 0 ? up : down}`);
export function readingWords({ L, a, b }: Lab): { label: string; text: string }[] {
  const C = Math.hypot(a, b);
  return [
    { label: "Lightness", text: `${Math.round(L)} of 100 (0 is black)` },
    { label: "Strength of colour", text: `${Math.round(C)}, ${C < 10 ? "greyish" : C < 30 ? "soft" : C < 55 ? "clear" : "vivid"}` },
    { label: "Red or green", text: way(a, "red", "green") },
    { label: "Yellow or blue", text: way(b, "yellow", "blue") },
  ];
}
/** The part of the curve the eye sees, 400 to 700 nm, each point with the colour of its light. */
export function curvePoints(r: number[]): { nm: number; pct: number; hue: string }[] {
  const hue = (nm: number) => (nm < 440 ? "violet" : nm < 490 ? "blue" : nm < 560 ? "green" : nm < 590 ? "yellow" : nm < 620 ? "orange" : "red");
  return r.map((pct, i) => ({ nm: FROM + i * STEP, pct, hue: hue(FROM + i * STEP) })).filter(p => p.nm >= 400 && p.nm <= 700);
}
/** Basic colours a person could call the same thing. Every pair counts both ways. */
const NEAR: Record<(typeof COLOURS)[number], readonly string[]> = {
  white: ["beige", "grey"], black: ["grey", "navy", "brown"], grey: ["white", "black", "navy", "blue", "beige", "brown", "purple", "green"], navy: ["blue", "black", "grey", "purple", "turquoise"],
  blue: ["navy", "turquoise", "purple", "grey"], turquoise: ["blue", "green", "navy"], green: ["turquoise", "yellow", "grey", "brown"], yellow: ["orange", "green", "beige", "brown"],
  orange: ["yellow", "red", "brown", "pink", "beige"], red: ["orange", "pink", "brown", "purple"], pink: ["red", "purple", "orange", "beige"], purple: ["pink", "blue", "navy", "red", "grey"],
  brown: ["orange", "red", "yellow", "beige", "black", "grey", "green"], beige: ["white", "grey", "yellow", "orange", "pink", "brown"],
};
/** True only when the two can hardly be the same colour, like a blue and an orange: most likely the wrong file. Never said when one is not known. */
export function unlikeColour(wanted: string | null | undefined, read: string | null | undefined): boolean {
  const a = NEAR[wanted as keyof typeof NEAR];
  return !!a && !!read && read in NEAR && wanted !== read && !a.includes(read);
}
/** How much dye a reading shows: Kubelka-Munk K/S where the cloth takes up the most light, 400 to 700 nm. Also a suggestion. */
export function depthOf(r: number[]): Depth {
  const low = r.slice(4, 35).sort((x, y) => x - y).slice(0, 3).reduce((s, v) => s + v, 0) / 300, R = Math.max(low, 0.001), ks = (1 - Math.min(R, 1)) ** 2 / (2 * R);
  return ks < 1.2 ? "light" : ks < 9 ? "medium" : ks < 19 ? "dark" : "extra dark";
}
/** Basic colour, depth and glow as read off the swatch. Cloth that sends back more light than falls on it is fluorescent. */
export function suggestFrom(s: Pick<SwatchReading, "lab" | "r">) {
  const colour = familyOf(s.lab);
  // Optical brightener also lifts a white above 100 in the blue: that is a white, not a fluorescent colour.
  return { colour, depth: colour === "white" ? "light" as const : depthOf(s.r), fluorescent: colour !== "white" && s.r.slice(4, 35).some(v => v > 104) };
}
/** A file sent with a form, read again on the server so that what is kept is what the file says. */
export function readingIn(q: { text?: unknown; reading?: unknown } | null | undefined): SwatchReading | { error: string } | null {
  if (!q) return null;
  if (typeof q.text !== "string" || q.text.length > QTX_MAX) return { error: "The colour file could not be read. Export only the reading you need." };
  return swatchOf(readQtx(q.text).readings, Number(q.reading)) ?? { error: "Choose which reading in the file is the colour wanted." };
}
