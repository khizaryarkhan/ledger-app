/**
 * What a customer asks for with a sample (pure, client-safe). The lists follow the request forms of testing labs and buyers: why it came, how the
 * colour is judged, what the goods are for, and which tests are wanted. Everything here is asked, never guessed: a blank stays blank.
 */

import { METRICS, type Limits } from "@/lib/dyeing/testing";
import { LIGHT_SOURCES } from "@/lib/dyeing/shades";

export type SampleKind = "dip" | "repeat" | "test";
export const SAMPLE_KINDS: { value: SampleKind; label: string; detail: string }[] = [
  { value: "dip", label: "New lab dip", detail: "Match a colour for the first time" },
  { value: "repeat", label: "Repeat", detail: "A colour you have matched before" },
  { value: "test", label: "Testing only", detail: "Test the fabric, no colour to match" },
];
export const INCOMING: { value: string; label: string }[] = [
  { value: "greige", label: "Grey (not treated)" }, { value: "scoured", label: "Scoured" }, { value: "bleached", label: "Bleached, ready to dye" }, { value: "mercerised", label: "Mercerised" },
  { value: "heatset", label: "Heat-set" }, { value: "dyed", label: "Already dyed" }, { value: "washed", label: "Garment or washed piece" },
];
export const END_USES: { value: string; label: string }[] = [
  { value: "baby", label: "Babywear" }, { value: "underwear", label: "Underwear, next to the skin" }, { value: "tops", label: "T-shirts and tops" }, { value: "sport", label: "Sportswear" },
  { value: "bottoms", label: "Trousers and bottoms" }, { value: "outer", label: "Outerwear" }, { value: "swim", label: "Swimwear" }, { value: "work", label: "Workwear and uniforms" }, { value: "home", label: "Home textiles" }, { value: "other", label: "Other" },
];
export const MAX_OPTIONS = 6;
/** The buyer's limits met most often (dE, CMC 2:1), said in plain words. A guide to read by: nothing passes or fails on it. */
export const TOLERANCES: { value: string; meaning: string }[] = [
  { value: "0.5", meaning: "very strict, almost no difference" },
  { value: "0.8", meaning: "strict, hard to see side by side" },
  { value: "1", meaning: "common, a slight difference" },
  { value: "1.2", meaning: "a little relaxed, just visible" },
  { value: "1.5", meaning: "relaxed, visible side by side" },
  { value: "2", meaning: "loose, easy to see" },
];
/** "1" reads as "1.0", the way a buyer writes it. */
export const toleranceText = (v: string | number) => (Number.isInteger(Number(v)) ? Number(v).toFixed(1) : String(Number(v)));
export const isUsualTolerance = (v: string) => v.trim() !== "" && TOLERANCES.some(x => Number(x.value) === Number(v));
export const WASH_TEMPS = [30, 40, 50, 60, 95] as const;

export type Metric = { key: string; label: string; min: number; max: number; step?: number };
const known = (key: string): Metric => METRICS.find(m => m.key === key)!;
/** The tests a customer may ask for, and the figures each one gives. Composition, GSM and width are read from the test's own fields. */
export const SAMPLE_TESTS: { key: string; label: string; metrics: Metric[] }[] = [
  { key: "composition", label: "Composition", metrics: [] }, { key: "gsm", label: "GSM", metrics: [] }, { key: "width", label: "Width", metrics: [] },
  { key: "shrinkage", label: "Shrinkage", metrics: [known("shrinkL"), known("shrinkW")] }, { key: "torque", label: "Twisting (spirality)", metrics: [known("torque")] },
  { key: "washing", label: "Fastness to washing", metrics: [known("washChange"), known("washStain")] }, { key: "rubbing", label: "Fastness to rubbing", metrics: [known("rubDry"), known("rubWet")] },
  { key: "perspiration", label: "Fastness to sweat", metrics: [{ key: "sweatChange", label: "Sweat: colour change", min: 1, max: 5, step: 0.5 }, { key: "sweatStain", label: "Sweat: staining", min: 1, max: 5, step: 0.5 }] },
  { key: "water", label: "Fastness to water", metrics: [{ key: "waterStain", label: "Water: staining", min: 1, max: 5, step: 0.5 }] },
  { key: "light", label: "Fastness to light", metrics: [{ key: "light", label: "Light (blue scale 1 to 8)", min: 1, max: 8, step: 0.5 }] },
  { key: "pilling", label: "Pilling", metrics: [{ key: "pilling", label: "Pilling grade", min: 1, max: 5, step: 0.5 }] },
  { key: "ph", label: "pH", metrics: [known("ph")] },
];
export const SAMPLE_METRICS: Metric[] = SAMPLE_TESTS.flatMap(t => t.metrics);
export const metricsOf = (tests: readonly string[] | null | undefined): Metric[] => SAMPLE_TESTS.filter(t => tests?.includes(t.key)).flatMap(t => t.metrics);
/** How one figure is asked for inside its test, where the test's own name already stands beside it. */
export const RESULT_PARTS: Record<string, { label: string; unit?: string; hint?: string }> = {
  shrinkL: { label: "Length", unit: "%", hint: "-3 when it shrank 3%" }, shrinkW: { label: "Width", unit: "%", hint: "-3 when it shrank 3%" }, torque: { label: "Twist", unit: "%" },
  washChange: { label: "Colour change" }, washStain: { label: "Staining on white cloth" }, rubDry: { label: "Dry" }, rubWet: { label: "Wet" }, sweatChange: { label: "Colour change" }, sweatStain: { label: "Staining on white cloth" },
  waterStain: { label: "Staining on white cloth" }, light: { label: "Grade on the blue scale" }, pilling: { label: "Grade" }, ph: { label: "pH", hint: "7 is neutral" },
};
/** The half grades of a scale, best first. Null for a figure that is measured, not graded. */
export function gradesOf(m: Metric): { value: string; label: string }[] | null {
  if (m.step !== 0.5) return null;
  return Array.from({ length: (m.max - m.min) * 2 + 1 }, (_, i) => m.max - i / 2).map(g => ({ value: String(g), label: g === m.max ? `${g}, best` : g === m.min ? `${g}, worst` : String(g) }));
}
/** The newest figure of everything measured. Tests come newest first, and the parts of one test may be found on different days. */
export const newestMeasured = (tests: Found[]): Record<string, number> => Object.assign({}, ...[...tests].reverse().map(f => f.measured ?? {}));
/** What was found last for each test, in words: { washing: "4 / 4.5" }. */
export function foundBefore(tests: Found[]): Record<string, string> {
  const last = newestMeasured(tests);
  return Object.fromEntries(SAMPLE_TESTS.filter(x => x.metrics.some(m => last[m.key] != null)).map(x => [x.key, x.metrics.map(m => last[m.key] ?? "-").join(" / ")]));
}
/** How many results are in one test: fastness to washing is one, however many grades it has. */
export const countFound = (f: Found & { construction?: string | null }): number =>
  [f.fibres?.length, f.gsm != null, f.width != null, f.construction].filter(Boolean).length + SAMPLE_TESTS.filter(x => x.metrics.some(m => f.measured?.[m.key] != null)).length;
/** What the button will do: "Save 2 results, 3 still to do". */
export function saveWords(now: number, asked: number, left: number): string {
  if (!now) return "Save";
  return `Save ${now} ${now === 1 ? "result" : "results"}${!asked ? "" : left ? `, ${left} still to do` : ", all done"}`;
}
/** The laboratory results of one test, a line for each: { label: "Shrinkage", value: "length -3%, width -2%" }. */
export function resultLines(f: Found): { label: string; value: string }[] {
  return SAMPLE_TESTS.flatMap(x => {
    const got = x.metrics.filter(m => f.measured?.[m.key] != null);
    const one = (m: Metric) => { const p = RESULT_PARTS[m.key], v = `${f.measured![m.key]}${p?.unit ?? ""}`; return x.metrics.length > 1 && p ? `${p.label.toLowerCase()} ${v}` : v; };
    return got.length ? [{ label: x.label, value: got.map(one).join(", ") }] : [];
  });
}
export const testLabel = (key: string) => SAMPLE_TESTS.find(t => t.key === key)?.label ?? key;
const labelOf = (list: { value: string; label: string }[]) => (v: string | null | undefined) => list.find(x => x.value === v)?.label ?? null;
export const kindLabel = labelOf(SAMPLE_KINDS), incomingLabel = labelOf(INCOMING), endUseLabel = labelOf(END_USES), lightLabel = labelOf(LIGHT_SOURCES);
/** "D65, daylight, then TL84, store light". */
export const lightsText = (a: string | null | undefined, b?: string | null): string | null => [lightLabel(a), lightLabel(b)].filter(Boolean).join(", then ") || null;

/** Figures of the asked tests as typed: blanks dropped, anything outside its scale refused. */
export function readMeasured(raw: unknown): { measured: Record<string, number> } | { error: string } {
  const measured: Record<string, number> = {}, from = (raw ?? {}) as Record<string, unknown>;
  for (const m of SAMPLE_METRICS) {
    const v0 = from[m.key];
    if (v0 === null || v0 === undefined || String(v0).trim() === "") continue;
    const v = Number(v0);
    if (!Number.isFinite(v) || v < m.min || v > m.max) return { error: `${m.label} must be between ${m.min} and ${m.max}.` };
    if (m.step && Math.abs(v / m.step - Math.round(v / m.step)) > 1e-9) return { error: `${m.label} goes in half grades.` };
    measured[m.key] = Math.round(v * 100) / 100;
  }
  return { measured };
}
type Found = { fibres?: unknown[]; gsm?: number | null; width?: number | null; measured?: Record<string, number> };
/** Asked for and not recorded in any test yet. */
export function testsMissing(asked: readonly string[] | null | undefined, tests: Found[]): string[] {
  const last = newestMeasured(tests);
  const done = (key: string) => tests.some(f => (key === "composition" ? !!f.fibres?.length : key === "gsm" ? f.gsm != null : key === "width" ? f.width != null : false)) || (!!metricsOf([key]).length && metricsOf([key]).every(m => last[m.key] != null));
  return (asked ?? []).filter(k => !done(k)).map(testLabel);
}

/** What this customer's saved test limits ask for, in words, so nobody types them again for each sample. */
export function limitsText(l: Limits): string[] {
  return [
    l.minFastness != null && `fastness at least grade ${l.minFastness}`, l.shrinkLPct != null && `length change up to ${l.shrinkLPct}%`, l.shrinkWPct != null && `width change up to ${l.shrinkWPct}%`, l.torquePct != null && `twisting up to ${l.torquePct}%`,
    (l.phMin != null || l.phMax != null) && (l.phMin != null && l.phMax != null ? `pH ${l.phMin} to ${l.phMax}` : l.phMin != null ? `pH at least ${l.phMin}` : `pH up to ${l.phMax}`),
    l.gsmTolPct != null && `GSM within ${l.gsmTolPct}%`, l.widthTolPct != null && `width within ${l.widthTolPct}%`,
  ].filter((x): x is string => !!x);
}

/** What a customer asked for last time, offered again: the same buyer judges under the same lights. */
export type SampleDefaults = { sampleNo: string | null; light1: string | null; light2: string | null; optionsWanted: number | null; tolerance: number | null; testStandard: string | null; washTemp: number | null };
export type EarlierSample = { id: string; sampleNo: string; colour: string; receivedDate: string; shadeId: string | null; colourText: string | null; itemId: string | null; statedFabric: string | null; brand: string | null; endUse: string | null; processes: string[] | null; finishes: string[] | null };
export type SampleStart = { defaults: SampleDefaults | null; earlier: EarlierSample[]; brands: string[]; limits: string[] };

type Tested = { figures: { fibres?: { fibre: string; pct?: number | null }[]; gsm?: number | null; width?: number | null; widthForm?: string | null; construction?: string | null; measured?: Record<string, number> }; testDate: string; method: string | null };
/** One line per finding, its newest figure. `tests` come newest first. */
export function resultRows(tests: Tested[], fibres: (f: any[]) => string): { label: string; value: string; testDate: string; method: string | null }[] {
  const find = (label: string, of: (f: Tested["figures"]) => string | null) => {
    for (const t of tests) { const value = of(t.figures); if (value) return [{ label, value, testDate: t.testDate, method: t.method }]; }
    return [];
  };
  return [
    ...find("Composition", f => (f.fibres?.length ? fibres(f.fibres) : null)), ...find("GSM", f => (f.gsm != null ? String(f.gsm) : null)), ...find("Width", f => (f.width != null ? `${f.width} in, ${f.widthForm ?? "open"}` : null)),
    ...find("Construction", f => f.construction || null), ...SAMPLE_METRICS.flatMap(m => find(m.label, f => (f.measured?.[m.key] != null ? String(f.measured[m.key]) : null))),
  ];
}
