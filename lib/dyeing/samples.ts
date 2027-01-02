/**
 * Samples and fabric tests (pure, client-safe). A sample is a small piece a customer sends to get an answer: it is never stock, so it is
 * never dyed in bulk, delivered or billed. The lab tests the fabric and says what it really is; what the store first wrote is kept.
 * Design: docs/prd-sample-to-bulk.md, slice 1.
 */

import { fmt } from "@/lib/format";
import { isCalendarDay } from "@/lib/dyeing/job-card";
import { dipStage, type DipStage } from "@/lib/dyeing/lab-dips";
import { END_USES, INCOMING, MAX_OPTIONS, SAMPLE_KINDS, SAMPLE_METRICS, SAMPLE_TESTS, WASH_TEMPS, readMeasured, type SampleKind } from "@/lib/dyeing/sample-request";
import { FINISHES, PROCESSES } from "@/lib/dyeing/receiving";
import { LIGHT_SOURCES } from "@/lib/dyeing/shades";
import { cleanText, parseFibres, type Fibre } from "@/lib/dyeing/material-spec";

export type SampleStage = "test" | "report" | DipStage | "closed" | "cancelled";
export const SAMPLE_STAGE: Record<SampleStage, string> = { test: "To test", formula: "Ready to dye a lab dip", send: "Lab dip to send", answer: "Waiting for the customer", report: "Tested: send the results", closed: "Closed", cancelled: "Cancelled" };

/** Where a sample stands. A colour reference with no fabric has nothing to test. */
export function sampleStage(s: { kind?: string; status: string; hasFabric: boolean; tests: number; dips: { decision: string; sentDate: string | null }[] }): SampleStage {
  if (s.status === "Cancelled") return "cancelled";
  if (s.status === "Closed") return "closed";
  if (s.hasFabric && s.tests === 0) return "test";
  return s.kind === "test" ? "report" : dipStage(s.dips);
}

type Progress = { kind?: string; status: string; hasFabric: boolean; stage: SampleStage; dips: { decision: string; sentDate: string | null }[] };

/** The steps this sample goes through, and how far it is. Nothing for a closed or cancelled one. */
export function sampleSteps(s: Progress): { label: string; state: "done" | "now" | "later" }[] {
  const steps: [SampleStage, string][] = [
    ...(s.hasFabric ? [["test", "Test the fabric"] as [SampleStage, string]] : []),
    ...(s.kind === "test" ? [["report", "Send the results"]] : [["formula", "Dye a lab dip"], ["send", "Send it"], ["answer", "Customer's answer"]]) as [SampleStage, string][],
  ];
  const at = steps.findIndex(([stage]) => stage === s.stage);
  return at < 0 ? [] : steps.map(([, label], i) => ({ label, state: i < at ? "done" : i === at ? "now" : "later" }));
}

/**
 * The ONE way this sample can be ended from here, in words that are true of it: results sent, colour approved, the customer saw a lab dip
 * and approved none, or nothing ever went out and it is simply cancelled.
 */
export type SampleEnd = { status: "Closed" | "Cancelled"; why: "results" | "approved" | "none_approved" | "not_sent"; label: string; text: string; needsReason: boolean };
export function sampleEnd(s: Progress): SampleEnd {
  if (s.kind === "test" && s.stage === "report") return { status: "Closed", why: "results", label: "Results sent, close it", text: "The results went to the customer.", needsReason: false };
  if (s.dips.some(d => d.decision === "Approved")) return { status: "Closed", why: "approved", label: "Close this sample", text: "The colour is approved and nothing more is to be dyed.", needsReason: false };
  if (s.dips.some(d => d.sentDate || d.decision !== "Pending")) return { status: "Closed", why: "none_approved", label: "Close without an approval", text: "The customer approved none of the lab dips and no more will be dyed.", needsReason: true };
  return { status: "Cancelled", why: "not_sent", label: "Cancel this sample", text: "The customer no longer wants it, or it was recorded by mistake.", needsReason: true };
}

/** How much fabric came: "10 g, A4 piece". Null when nobody said, or when only a colour came. */
export const fabricReceived = (s: { hasFabric: boolean; grams: number | null; size: string | null }): string | null =>
  (s.hasFabric && [s.grams != null ? `${fmt.qty(s.grams)} g` : "", s.size].filter(Boolean).join(", ")) || null;

const text = (v: unknown) => cleanText(v, 1000) || null;
const uuid = (v: unknown) => (typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v) ? v : null);
const given = (v: unknown) => v !== null && v !== undefined && String(v).trim() !== "";
const figure = (v: unknown) => (given(v) ? Number(v) : null);

export type SampleInput = Record<string, unknown> | null | undefined;
export type Sample = {
  receivedDate: string; hasFabric: boolean; shadeId: string | null; colour: string | null; statedFabric: string | null; itemId: string | null;
  grams: number | null; size: string | null; standardPlace: string | null; hasStandard: boolean; customerRef: string | null; neededBy: string | null; note: string | null;
  kind: SampleKind; repeatOfId: string | null; light1: string | null; light2: string | null; optionsWanted: number | null; tolerance: number | null; returnSwatch: boolean; returnFabric: boolean;
  incomingState: string | null; processes: string[] | null; finishes: string[] | null; brand: string | null; orderRef: string | null; styleNo: string | null; season: string | null; endUse: string | null;
  contact: string | null; rush: boolean; tests: string[] | null; testStandard: string | null; washTemp: number | null;
};
/** Only the choices on offer, in their own order; null when none. "bad" when something else was sent. */
function picks(raw: unknown, offered: readonly string[]): string[] | null | "bad" {
  if (raw === null || raw === undefined) return null;
  if (!Array.isArray(raw) || raw.some(x => !offered.includes(String(x)))) return "bad";
  const out = offered.filter(o => raw.includes(o));
  return out.length ? out : null;
}
const oneOf = (raw: unknown, offered: { value: string }[]) => { const v = text(raw); return v === null ? null : offered.some(o => o.value === v) ? v : "bad"; };

const LIMITS: [keyof Sample, string, number][] = [
  ["colour", "colour wanted", 120], ["statedFabric", "customer's description", 255], ["size", "size", 60],
  ["standardPlace", "place of the colour standard", 120], ["customerRef", "customer's sample number", 64], ["note", "note", 1000],
  ["brand", "buyer or brand", 120], ["orderRef", "order number", 64], ["styleNo", "style number", 64], ["season", "season", 32], ["contact", "contact", 120], ["testStandard", "test standard", 120],
];

/** Reads what was typed, or says in words what is wrong with it. */
export function readSample(raw: SampleInput): { sample: Sample } | { error: string } {
  const kind = (raw?.kind ?? "dip") as SampleKind;
  if (!SAMPLE_KINDS.some(k => k.value === kind)) return { error: "Choose the request type." };
  const testing = kind === "test", hasFabric = testing || raw?.hasFabric !== false;
  const light1 = oneOf(raw?.light1, LIGHT_SOURCES), light2 = oneOf(raw?.light2, LIGHT_SOURCES), incoming = oneOf(raw?.incomingState, INCOMING), endUse = oneOf(raw?.endUse, END_USES);
  if ([light1, light2, incoming, endUse].includes("bad")) return { error: "Choose each answer from its list." };
  const processes = picks(raw?.processes, PROCESSES), finishes = picks(raw?.finishes, FINISHES), tests = picks(raw?.tests, SAMPLE_TESTS.map(t => t.key));
  if (processes === "bad" || finishes === "bad" || tests === "bad") return { error: "Choose dye methods, finishes and tests from their lists." };
  const s: Sample = {
    receivedDate: String(raw?.receivedDate ?? ""), hasFabric, shadeId: uuid(raw?.shadeId), colour: text(raw?.colour),
    statedFabric: hasFabric ? text(raw?.statedFabric) : null, itemId: hasFabric ? uuid(raw?.itemId) : null,
    grams: hasFabric ? figure(raw?.grams) : null, size: hasFabric ? text(raw?.size) : null,
    hasStandard: raw?.hasStandard === true, standardPlace: raw?.hasStandard === true ? text(raw?.standardPlace) : null,
    customerRef: text(raw?.customerRef), neededBy: text(raw?.neededBy), note: text(raw?.note),
    kind, repeatOfId: kind === "repeat" ? uuid(raw?.repeatOfId) : null, light1, light2, optionsWanted: figure(raw?.optionsWanted), tolerance: figure(raw?.tolerance),
    returnSwatch: raw?.returnSwatch === true && raw?.hasStandard === true, returnFabric: raw?.returnFabric === true && hasFabric,
    incomingState: hasFabric ? incoming : null, processes, finishes, brand: text(raw?.brand), orderRef: text(raw?.orderRef), styleNo: text(raw?.styleNo), season: text(raw?.season), endUse, contact: text(raw?.contact),
    rush: raw?.rush === true, tests, testStandard: text(raw?.testStandard), washTemp: figure(raw?.washTemp),
  };
  // Nothing about a colour is kept for a piece that is only tested.
  if (testing) Object.assign(s, { shadeId: null, colour: null, hasStandard: false, standardPlace: null, returnSwatch: false, light1: null, light2: null, optionsWanted: null, tolerance: null });
  if (!isCalendarDay(s.receivedDate)) return { error: "Give the day it was received." };
  if (!testing && given(raw?.shadeId) && !s.shadeId) return { error: "Choose the colour from the list." };
  if (hasFabric && given(raw?.itemId) && !s.itemId) return { error: "Choose the fabric from the list." };
  if (testing && !s.tests) return { error: "Tick the tests the customer wants." };
  if (!testing && !s.shadeId && !s.colour && !s.hasStandard && !s.repeatOfId && raw?.hasReading !== true) return { error: "Say which colour the customer wants: choose one, give its number, or tick that a swatch came." };
  if (s.light2 && !s.light1) return { error: "Choose the first light before the second." };
  if (s.light2 && s.light2 === s.light1) return { error: "The second light is the same as the first." };
  if (s.optionsWanted !== null && !(Number.isInteger(s.optionsWanted) && s.optionsWanted >= 1 && s.optionsWanted <= MAX_OPTIONS)) return { error: `Ask for 1 to ${MAX_OPTIONS} options.` };
  if (s.tolerance !== null && !(s.tolerance > 0 && s.tolerance <= 10)) return { error: "The buyer's tolerance is a dE above 0 and up to 10." };
  if (s.washTemp !== null && !(WASH_TEMPS as readonly number[]).includes(s.washTemp)) return { error: "Choose the wash temperature from the list." };
  if (s.shadeId) s.colour = null;   // the shade record says it
  if (s.neededBy && !isCalendarDay(s.neededBy)) return { error: "Needed by is not a real day." };
  if (s.neededBy && s.neededBy < s.receivedDate) return { error: "Needed by is before the day it was received." };
  if (s.grams !== null && !(s.grams > 0 && s.grams <= 100000)) return { error: "The weight is in grams, above 0 and up to 100,000." };
  for (const [key, label, max] of LIMITS) if (String(raw?.[key] ?? "").trim().length > max) return { error: `Keep the ${label} under ${max} characters.` };
  return { sample: s };
}

/**
 * The lab must know whether there is enough to dye and test, so fabric comes with its weight. A sample recorded before this was asked
 * may still be changed without one, but a weight once given is not taken away.
 */
export const weightProblem = (s: { hasFabric: boolean; grams: number | null }, before?: { grams: number | null }): string | null =>
  s.hasFabric && s.grams === null && (!before || before.grams !== null) ? "Give the weight of the fabric in grams. The lab needs to know if there is enough to dye and test." : null;

// ── the fabric test ──

export type TestFigures = { fibres: Fibre[]; gsm: number | null; width: number | null; widthForm: "open" | "tube" | null; construction: string | null; /** 0201: fastness, shrinkage and the other tests asked for. */ measured?: Record<string, number> };
export type FabricTest = { testDate: string; testedBy: string | null; method: string | null; note: string | null; itemId: string; figures: TestFigures };

/** What the lab found, and the fabric it says this is. At least one finding is needed: choosing a fabric with nothing behind it is not a test. */
export function readFabricTest(raw: SampleInput, fibreList: string[]): { test: FabricTest } | { error: string } {
  const testDate = String(raw?.testDate ?? "");
  if (!isCalendarDay(testDate)) return { error: "Give the day it was tested." };
  const parsed = parseFibres(raw?.fibres, fibreList);
  if ("error" in parsed) return parsed;
  const gsm = figure(raw?.gsm), width = figure(raw?.width);
  if (gsm !== null && !(gsm > 0 && gsm <= 2000)) return { error: "GSM must be above 0 and up to 2,000." };
  if (width !== null && !(width > 0 && width <= 500)) return { error: "The width is in inches, above 0 and up to 500." };
  const construction = text(raw?.construction);
  for (const [v, label, max] of [[raw?.construction, "construction", 160], [raw?.testedBy, "tester's name", 80], [raw?.method, "method", 120], [raw?.note, "note", 500]] as const) {
    if (String(v ?? "").trim().length > max) return { error: `Keep the ${label} under ${max} characters.` };
  }
  const more = readMeasured(raw?.measured);
  if ("error" in more) return more;
  const measured = Object.keys(more.measured).length ? { measured: more.measured } : {};
  if (!parsed.fibres.length && gsm === null && width === null && !construction && !measured.measured) return { error: "Enter what the test found: the composition, the GSM, the width or the construction." };
  const itemId = uuid(raw?.itemId);
  if (!itemId) return { error: "Choose the fabric this is." };
  return { test: {
    testDate, testedBy: text(raw?.testedBy), method: text(raw?.method), note: text(raw?.note), itemId,
    figures: { fibres: parsed.fibres, gsm, width, widthForm: width === null ? null : raw?.widthForm === "tube" ? "tube" : "open", construction, ...measured },
  } };
}

export const fibreText = (f: Fibre[]) => f.map(x => `${x.pct != null ? `${x.pct}% ` : ""}${x.fibre}`).join(" ");

/** What a test found of the cloth itself, a line for each. */
export const fabricLines = (f: TestFigures): { label: string; value: string }[] => [
  { label: "Composition", value: fibreText(f.fibres) }, { label: "GSM", value: f.gsm != null ? String(f.gsm) : "" },
  { label: "Width", value: f.width != null ? `${f.width} in, ${f.widthForm ?? "open"}` : "" }, { label: "Construction and yarn", value: f.construction ?? "" },
].filter(l => l.value);

/** One line of findings: "95% Cotton 5% Elastane · 182 gsm · 60 in open". */
export const findingsText = (f: TestFigures) => [
  fibreText(f.fibres), f.gsm != null ? `${f.gsm} gsm` : "", f.width != null ? `${f.width} in ${f.widthForm ?? "open"}` : "", f.construction ?? "",
  ...SAMPLE_METRICS.filter(m => f.measured?.[m.key] != null).map(m => `${m.label} ${f.measured![m.key]}`),
].filter(Boolean).join(" · ");

/** Points of a fibre share that a test and a fabric record may differ by and still be the same cloth. */
export const FIBRE_TOLERANCE = 3;

/** Why the tested fibres do not look like the fabric chosen, or null. A question for the lab, never a refusal. */
export function fibreMismatch(tested: Fibre[], chosen: Fibre[] | null | undefined): string | null {
  if (!tested.length || !chosen?.length) return null;
  const extra = tested.find(t => !chosen.some(c => c.fibre === t.fibre)), missing = chosen.find(c => !tested.some(t => t.fibre === c.fibre));
  if (extra) return `The test found ${extra.fibre}, which this fabric does not list.`;
  if (missing) return `This fabric lists ${missing.fibre}, which the test did not find.`;
  const off = tested.find(t => { const c = chosen.find(x => x.fibre === t.fibre)!; return t.pct != null && c.pct != null && Math.abs(t.pct - c.pct) > FIBRE_TOLERANCE; });
  return off ? `The test found ${off.pct}% ${off.fibre}; this fabric is recorded with ${chosen.find(c => c.fibre === off.fibre)!.pct}%.` : null;
}
