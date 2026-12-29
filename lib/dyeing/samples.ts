/**
 * Samples and fabric tests (pure, client-safe). A sample is a small piece a customer sends to get an answer: it is never stock, so it is
 * never dyed in bulk, delivered or billed. The lab tests the fabric and says what it really is; what the store first wrote is kept.
 * Design: docs/prd-sample-to-bulk.md, slice 1.
 */

import { isCalendarDay } from "@/lib/dyeing/job-card";
import { dipStage, type DipStage } from "@/lib/dyeing/lab-dips";
import { cleanText, parseFibres, type Fibre } from "@/lib/dyeing/material-spec";

export type SampleStage = "test" | DipStage | "closed" | "cancelled";
export const SAMPLE_STAGE: Record<SampleStage, string> = { test: "To test", formula: "Ready to dye a lab dip", send: "Lab dip to send", answer: "Waiting for the customer", closed: "Closed", cancelled: "Cancelled" };

/** Where a sample stands. A colour reference with no fabric has nothing to test. */
export function sampleStage(s: { status: string; hasFabric: boolean; tests: number; dips: { decision: string; sentDate: string | null }[] }): SampleStage {
  if (s.status === "Cancelled") return "cancelled";
  if (s.status === "Closed") return "closed";
  return s.hasFabric && s.tests === 0 ? "test" : dipStage(s.dips);
}

const text = (v: unknown) => cleanText(v, 1000) || null;
const uuid = (v: unknown) => (typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v) ? v : null);
const given = (v: unknown) => v !== null && v !== undefined && String(v).trim() !== "";
const figure = (v: unknown) => (given(v) ? Number(v) : null);

export type SampleInput = Record<string, unknown> | null | undefined;
export type Sample = {
  receivedDate: string; hasFabric: boolean; shadeId: string | null; colour: string | null; statedFabric: string | null; itemId: string | null;
  grams: number | null; size: string | null; standardPlace: string | null; hasStandard: boolean; customerRef: string | null; neededBy: string | null; note: string | null;
};

const LIMITS: [keyof Sample, string, number][] = [
  ["colour", "colour wanted", 120], ["statedFabric", "customer's description", 255], ["size", "size", 60],
  ["standardPlace", "place of the colour standard", 120], ["customerRef", "customer's reference", 64], ["note", "note", 1000],
];

/** Reads what was typed, or says in words what is wrong with it. */
export function readSample(raw: SampleInput): { sample: Sample } | { error: string } {
  const hasFabric = raw?.hasFabric !== false;
  const s: Sample = {
    receivedDate: String(raw?.receivedDate ?? ""), hasFabric, shadeId: uuid(raw?.shadeId), colour: text(raw?.colour),
    statedFabric: hasFabric ? text(raw?.statedFabric) : null, itemId: hasFabric ? uuid(raw?.itemId) : null,
    grams: hasFabric ? figure(raw?.grams) : null, size: hasFabric ? text(raw?.size) : null,
    hasStandard: raw?.hasStandard === true, standardPlace: raw?.hasStandard === true ? text(raw?.standardPlace) : null,
    customerRef: text(raw?.customerRef), neededBy: text(raw?.neededBy), note: text(raw?.note),
  };
  if (!isCalendarDay(s.receivedDate)) return { error: "Give the day it was received." };
  if (given(raw?.shadeId) && !s.shadeId) return { error: "Choose the shade from the list." };
  if (hasFabric && given(raw?.itemId) && !s.itemId) return { error: "Choose the fabric from the list." };
  if (!s.shadeId && !s.colour) return { error: "Say which colour the customer wants: choose a shade, or describe it." };
  if (s.shadeId) s.colour = null;   // the shade record says it
  if (s.neededBy && !isCalendarDay(s.neededBy)) return { error: "Needed by is not a real day." };
  if (s.neededBy && s.neededBy < s.receivedDate) return { error: "Needed by is before the day it was received." };
  if (s.grams !== null && !(s.grams > 0 && s.grams <= 100000)) return { error: "The weight is in grams, above 0 and up to 100,000." };
  for (const [key, label, max] of LIMITS) if (String(raw?.[key] ?? "").trim().length > max) return { error: `Keep the ${label} under ${max} characters.` };
  return { sample: s };
}

// ── the fabric test ──

export type TestFigures = { fibres: Fibre[]; gsm: number | null; width: number | null; widthForm: "open" | "tube" | null; construction: string | null };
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
  if (!parsed.fibres.length && gsm === null && width === null && !construction) return { error: "Enter what the test found: the composition, the GSM, the width or the construction." };
  const itemId = uuid(raw?.itemId);
  if (!itemId) return { error: "Choose the fabric this is." };
  return { test: {
    testDate, testedBy: text(raw?.testedBy), method: text(raw?.method), note: text(raw?.note), itemId,
    figures: { fibres: parsed.fibres, gsm, width, widthForm: width === null ? null : raw?.widthForm === "tube" ? "tube" : "open", construction },
  } };
}

export const fibreText = (f: Fibre[]) => f.map(x => `${x.pct != null ? `${x.pct}% ` : ""}${x.fibre}`).join(" ");

/** One line of findings: "95% Cotton 5% Elastane · 182 gsm · 60 in open". */
export const findingsText = (f: TestFigures) => [
  fibreText(f.fibres), f.gsm != null ? `${f.gsm} gsm` : "", f.width != null ? `${f.width} in ${f.widthForm ?? "open"}` : "", f.construction ?? "",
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
