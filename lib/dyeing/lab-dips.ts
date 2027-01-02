/**
 * Lab dips and colour approvals (pure, client-safe). A lab dip is one small dyed piece sent to the customer; a round may hold options A, B, C.
 * Each dip keeps the amounts it was dyed with, for good. No formula exists until the customer says yes: then the approved dip becomes one.
 * Design: docs/prd-sample-to-bulk.md, slice 2.
 */

import { convert, uom } from "@/lib/inventory/uom";
import { isCalendarDay } from "@/lib/dyeing/job-card";
import { cleanText } from "@/lib/dyeing/material-spec";
import { lineErrors, type FormulaLineInput } from "@/lib/formulas/formula";

/** The smallest share a dip may state: the scale of the formula it becomes. */
const SCALE = 1e6;
export const LAB_GRAMS = 10;
export const LAB_STOCK_PCT = 1;
export const LAB_STRENGTHS = ["0.1", "0.5", "1", "2", "5"];
/** A line whose strength nobody chose for this lab dip: it follows the dye's own bottle. */
export const DYE_OWN = "own";
/** The strength of a dye's bottle as the form writes it: "" = weighed dry. */
export const strengthOf = (dye: { labStrength?: number | null } | undefined): string => (dye?.labStrength === 0 ? "" : String(dye?.labStrength ?? LAB_STOCK_PCT));

export type LabLine = { itemId: string; itemName: string; uom: string | null; basis: string; amount: number; unit: string | null; step: string | null; stockPct: number | null };
export type LabRecipe = { grams: number; ratio: number | null; startId: string | null; startName: string | null; lines: LabLine[] };

export const DIP_DECISIONS = ["Approved", "Adjust", "Rejected"] as const;
export type DipDecision = (typeof DIP_DECISIONS)[number];
export const DECISION_LABEL: Record<string, string> = { Pending: "No answer yet", Approved: "Approved", Adjust: "To adjust", Rejected: "Rejected", NotChosen: "Another option was chosen" };
export const DIP_REASONS: Record<string, string> = {
  light: "Too light", dark: "Too dark", red: "Too red", green: "Too green", blue: "Too blue", yellow: "Too yellow", dull: "Too dull", bright: "Too bright", uneven: "Uneven", other: "Other",
};

export const dipName = (d: { round: number; option: string }) => `Round ${d.round}, option ${d.option}`;

type Raw = Record<string, any> | null | undefined;
const given = (v: unknown) => v !== null && v !== undefined && String(v).trim() !== "";
const uuid = (v: unknown) => (typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v) ? v : null);
const text = (v: unknown) => cleanText(v, 1000) || null;
const long = (raw: Raw, fields: [string, string, number][]) => {
  const f = fields.find(([k, , max]) => String(raw?.[k] ?? "").trim().length > max);
  return f ? `Keep the ${f[1]} under ${f[2]} characters.` : null;
};

export type DipInput = {
  grams: number; ratio: number | null; startId: string | null; lines: (FormulaLineInput & { stockPct: number | null })[];
  swatchPlace: string | null; note: string | null; sentDate: string | null; newRound: boolean;
};

export function readDip(raw: Raw): { dip: DipInput } | { error: string } {
  const grams = given(raw?.grams) ? Number(raw!.grams) : LAB_GRAMS, ratio = given(raw?.ratio) ? Number(raw!.ratio) : null;
  if (!(grams > 0 && grams <= 10000)) return { error: "The sample weight is in grams, above 0 and up to 10,000." };
  if (ratio !== null && !(ratio > 0 && ratio <= 1000)) return { error: "The liquor ratio must be above 0 and up to 1,000." };
  const rows: any[] = Array.isArray(raw?.lines) ? raw!.lines : [];
  if (rows.length > 100) return { error: "That is too many ingredients." };
  const lines = rows.map((l, i) => ({
    itemId: uuid(l?.itemId) ?? "", basis: String(l?.basis ?? ""), amount: Math.round(Number(l?.amount) * SCALE) / SCALE, unit: l?.basis === "per_litre" ? cleanText(l?.unit, 16) || null : null,
    step: cleanText(l?.step, 64) || null, sortOrder: i, stockPct: given(l?.stockPct) ? Number(l.stockPct) : null,
  }));
  const wrong = lineErrors(lines, { mediumRatio: ratio });
  if (wrong.length) return { error: wrong[0].replace("the formula's liquor ratio", "the liquor ratio") };
  const weak = lines.findIndex(l => l.stockPct !== null && !(l.stockPct > 0 && l.stockPct <= 100));
  if (weak >= 0) return { error: `Line ${weak + 1}: the solution strength is a percentage above 0 and up to 100.` };
  const sentDate = text(raw?.sentDate);
  if (sentDate && !isCalendarDay(sentDate)) return { error: "The day it was sent is not a real day." };
  const over = long(raw, [["swatchPlace", "place of the swatch", 120], ["note", "note", 500]]);
  if (over) return { error: over };
  return { dip: { grams, ratio, startId: uuid(raw?.startId), lines, swatchPlace: text(raw?.swatchPlace), note: text(raw?.note), sentDate, newRound: raw?.newRound === true } };
}

/** A dip is shown as two lists: the dyes, and what goes into the water. The item's own category says which; without one, how it is given does. */
export type DipGroup = "dye" | "chemical";
export const dipGroup = (category: string | null | undefined, basis: string): DipGroup => (category === "Dyes" ? "dye" : category === "Chemicals" ? "chemical" : basis === "pct_weight" ? "dye" : "chemical");

/** What one row may choose from: its own item, and those no other row of the same list has taken. */
export const rowChoices = <T extends { id: string }>(choices: T[], rows: { itemId: string }[], own: string): T[] => {
  const taken = new Set(rows.map(r => r.itemId));
  return choices.filter(c => c.id === own || !taken.has(c.id));
};

/** What is still wrong, said by name: the two lists have no line numbers to point at. */
export function dipProblem(lines: { itemId: string; basis: string; amount: string; step?: string }[], ratio: string, nameOf: (id: string) => string | undefined): string | null {
  const used = lines.filter(l => l.itemId || l.amount.trim());
  if (!used.length) return "Add at least one dye.";
  const seen = new Set<string>();
  for (const l of used) {
    const name = nameOf(l.itemId) ?? "One line";
    if (!l.itemId) return `Choose which dye or chemical the ${l.amount} is for.`;
    if (!(Number(l.amount) > 0)) return `${name}: type how much.`;
    const k = `${l.itemId}|${l.basis}|${(l.step ?? "").trim().toLowerCase()}`;
    if (seen.has(k)) return `${name} is on the list twice.`;
    seen.add(k);
  }
  if (!given(ratio) && used.some(l => l.basis === "per_litre")) return "Type how much water: what is given per litre depends on it.";
  return null;
}

/** Figures worth a second look. They never stop a save: a practice piece or a heavy black can be right. */
export const USUAL_PIECE_G = 100, USUAL_DYE_PCT = 10;
export const dyeTotal = (lines: { basis: string; amount: string }[]) => Number(lines.reduce((a, l) => a + (l.basis === "pct_weight" && Number(l.amount) > 0 ? Number(l.amount) : 0), 0).toFixed(6));

export type DipAnswer = { decision: DipDecision; decidedOn: string; saidBy: string | null; reason: string | null; note: string | null; shadeId: string | null; itemId: string | null; covers: string[]; bulkRatio: number | null };

export function readAnswer(raw: Raw): { answer: DipAnswer } | { error: string } {
  const decision = raw?.decision as DipDecision, decidedOn = String(raw?.decidedOn ?? "");
  if (!DIP_DECISIONS.includes(decision)) return { error: "Choose what the customer said." };
  if (!isCalendarDay(decidedOn)) return { error: "Give the day the customer answered." };
  const yes = decision === "Approved", reason = yes ? null : text(raw?.reason);
  if (!yes && (!reason || !Object.prototype.hasOwnProperty.call(DIP_REASONS, reason))) return { error: "Choose what was wrong with the colour." };
  const over = long(raw, [["saidBy", "name", 80], ["note", "note", 500]]);
  if (over) return { error: over };
  const bulkRatio = yes && given(raw?.bulkRatio) ? Number(raw!.bulkRatio) : null;
  if (bulkRatio !== null && !(bulkRatio > 0 && bulkRatio <= 1000)) return { error: "The liquor ratio for bulk must be above 0 and up to 1,000." };
  const covers = yes && Array.isArray(raw?.covers) ? raw!.covers.map(uuid) : [];
  if (covers.length > 50 || covers.includes(null)) return { error: "Choose the fabrics from the list." };
  return { answer: { decision, decidedOn, saidBy: text(raw?.saidBy), reason, note: text(raw?.note), shadeId: yes ? uuid(raw?.shadeId) : null, itemId: yes ? uuid(raw?.itemId) : null, covers: [...new Set(covers as string[])], bulkRatio } };
}

/** Where the next dip goes: another option of the last round, or the first of a new one. Null when a round is full. */
export function nextPlace(dips: { round: number; option: string }[], newRound: boolean): { round: number; option: string } | null {
  const last = Math.max(0, ...dips.map(d => d.round));
  if (!last || newRound) return { round: last + 1, option: "A" };
  const top = dips.filter(d => d.round === last).map(d => d.option).sort().pop()!;
  return top >= "Z" ? null : { round: last, option: String.fromCharCode(top.charCodeAt(0) + 1) };
}

export type DipStage = "formula" | "send" | "answer";
/** What a tested sample waits for: a dip not sent yet comes before an answer, and with neither the lab dyes the next one. */
export function dipStage(dips: { decision: string; sentDate: string | null }[]): DipStage {
  const open = dips.filter(d => d.decision === "Pending");
  return !open.length ? "formula" : open.some(d => !d.sentDate) ? "send" : "answer";
}

/**
 * What to weigh for one line on the lab's piece, never rounded: 0.005% of 10 g is 0.0005 g, which a stock quantity would lose.
 * `ml` is the volume of a prepared solution holding that weight. An ingredient kept in litres is measured, so it has only `ml`.
 */
export function labAmount(l: LabLine, r: { grams: number; ratio: number | null }): { grams: number | null; ml: number | null; other: string | null } {
  let grams: number | null = null;
  if (l.basis === "pct_weight") grams = (l.amount / 100) * r.grams;
  else {
    const unit = l.unit ?? l.uom, qty = l.amount * (r.grams / 1000) * (r.ratio ?? 0), kind = unit ? uom(unit)?.dimension : null;
    if (kind === "volume") { const c = convert(qty, unit!, "ml"); return { grams: null, ml: c.ok ? c.qty : null, other: null }; }
    if (kind !== "mass") return { grams: null, ml: null, other: `${labFigure(qty)} ${unit ?? ""}`.trim() };
    const c = convert(qty, unit!, "g");
    grams = c.ok ? c.qty : null;
  }
  return { grams, ml: grams !== null && l.stockPct ? (grams * 100) / l.stockPct : null, other: null };
}

/** Four significant figures, never as 5e-7: a dye at 0.0005 g has to read as that. */
export const labFigure = (n: number) => Number(n.toPrecision(4)).toLocaleString("en-GB", { maximumFractionDigits: 9 });
export const bathMl = (r: { grams: number; ratio: number | null }) => (r.ratio ? r.grams * r.ratio : null);

/** Whether a formula on file is exactly what was dyed, so approving it needs no new one. Order and notes do not matter. */
export function sameRecipe(a: { basis: string; itemId: string; amount: number; unit: string | null; step: string | null }[], b: typeof a) {
  const key = (l: (typeof a)[number]) => `${l.itemId}|${l.basis}|${Math.round(l.amount * SCALE)}|${l.basis === "per_litre" ? l.unit ?? "" : ""}|${(l.step ?? "").trim().toLowerCase()}`;
  return a.length === b.length && a.map(key).sort().join() === b.map(key).sort().join();
}

/** Which order colours and dye lots stop waiting, given every fabric this shade is now approved on. */
export function released<C extends { id: string; items: string[] }, L extends { id: string; items: string[]; waitsFor: string[] }>(covered: Set<string>, colours: C[], lots: L[]) {
  const all = (items: string[]) => items.length > 0 && items.every(i => covered.has(i));
  const yes = colours.filter(c => all(c.items)), ids = new Set(yes.map(c => c.id));
  return { colours: yes, lots: lots.filter(l => all(l.items) && l.waitsFor.every(c => ids.has(c))) };
}
