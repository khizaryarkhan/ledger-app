/**
 * Formulas and trials: the pure rules. Client-safe, no db.
 *
 * A FORMULA is an ingredient list for treating one load of material, given either as a percentage of the load's weight
 * ("2.5 % of load weight") or as an amount per litre of the medium it is dissolved in ("20 g per litre"). Neutral on
 * purpose: a dye recipe, a coating mix, a seasoning blend, a plating bath. Formulas are versioned; only an APPROVED one may
 * be used on a load, and using it freezes a snapshot of the scaled quantities so a later edit never changes a load in flight.
 *
 * A TRIAL is a small sample the customer approves (a lab dip, a sample batch). If a formula has trials, its latest one must
 * be approved before the formula can be.
 */

import { convert } from "@/lib/inventory/uom";
import { roundQty } from "@/lib/inventory/round";

export const FORMULA_STATUSES = ["Draft", "Trial", "Approved", "Retired"] as const;
export type FormulaStatus = (typeof FORMULA_STATUSES)[number];
export const TRIAL_DECISIONS = ["Pending", "Approved", "Adjust", "Rejected"] as const;
export type TrialDecision = (typeof TRIAL_DECISIONS)[number];
export const BASES = ["pct_weight", "per_litre"] as const;
export type Basis = (typeof BASES)[number];
export const BASIS_LABEL: Record<Basis, string> = { pct_weight: "% of batch weight", per_litre: "per litre of medium" };

/** A typo guard, not a business rule: no real ingredient is a thousand percent of the load. */
export const MAX_PCT = 1000;

const NEXT: Record<FormulaStatus, FormulaStatus[]> = {
  Draft: ["Trial", "Approved", "Retired"],
  Trial: ["Draft", "Approved", "Retired"],
  Approved: ["Retired"],
  Retired: [],
};
/** Only a draft or a formula out for trial can change; an approved one is replaced by a new version, never edited. */
export const canEditFormula = (s: string) => s === "Draft" || s === "Trial";
export const isFormulaStatus = (s: unknown): s is FormulaStatus => FORMULA_STATUSES.includes(s as FormulaStatus);
export const isTrialDecision = (s: unknown): s is TrialDecision => TRIAL_DECISIONS.includes(s as TrialDecision);

/** Why a formula cannot move to `to`, or null. `trials` are oldest first. */
export function statusChangeError(from: string, to: string, trials: { decision: string }[]): string | null {
  if (!isFormulaStatus(from) || !isFormulaStatus(to)) return "Unknown status.";
  if (!NEXT[from].includes(to)) return `A ${from.toLowerCase()} formula cannot become ${to.toLowerCase()}.`;
  if (to === "Approved" && trials.length) {
    const last = trials[trials.length - 1].decision;
    if (last === "Pending") return "The latest trial is still waiting for the customer's decision.";
    if (last !== "Approved") return `The latest trial was ${last === "Adjust" ? "sent back for adjustment" : "rejected"}; run another trial or change the formula first.`;
  }
  return null;
}

export type FormulaLineInput = { itemId: string; basis: string; amount: number; unit?: string | null; step?: string | null; sortOrder?: number; note?: string | null };

/** Everything wrong with a formula's lines, in words. Empty = valid. */
export function lineErrors(lines: FormulaLineInput[], opts: { mediumRatio: number | null }): string[] {
  const errs: string[] = [];
  if (!lines.length) return ["Add at least one ingredient."];
  const seen = new Set<string>();
  lines.forEach((l, i) => {
    const n = i + 1;
    if (!l.itemId) errs.push(`Line ${n}: choose an item.`);
    if (!(BASES as readonly string[]).includes(l.basis)) { errs.push(`Line ${n}: choose how the amount is given.`); return; }
    if (!(Number.isFinite(l.amount) && l.amount > 0)) errs.push(`Line ${n}: the amount must be more than zero.`);
    else if (l.basis === "pct_weight" && l.amount > MAX_PCT) errs.push(`Line ${n}: ${l.amount} % of the batch weight looks like a typing slip.`);
    if (l.basis === "per_litre" && !(opts.mediumRatio && opts.mediumRatio > 0)) errs.push(`Line ${n}: an amount per litre needs the formula's medium ratio.`);
    const key = `${l.itemId}|${(l.step ?? "").trim().toLowerCase()}|${l.basis}`;
    if (seen.has(key)) errs.push(`Line ${n}: that item is already listed in the same step.`);
    seen.add(key);
  });
  return errs;
}

export type ScaledLine = { itemId: string; itemName: string; step: string | null; basis: Basis; amount: number; unit: string | null; sortOrder: number; qty: number; baseUom: string | null; note: string | null };
export type ItemFacts = { name: string; baseUom: string | null };

/**
 * The quantity of each ingredient for one load, in each item's own base unit.
 *  - "% of load weight": amount / 100 x the load quantity, in the load's unit.
 *  - "per litre of medium": amount x litres of medium, where litres = load quantity x the formula's medium ratio
 *    (litres of medium per one load unit), in the line's own unit.
 * A quantity that cannot be expressed in the item's base unit (different kinds of unit) is an error, never a guess.
 */
export function scaleFormula(
  lines: FormulaLineInput[],
  ctx: { loadQty: number; loadUom: string | null; mediumRatio: number | null },
  items: Map<string, ItemFacts>,
): { lines: ScaledLine[]; mediumLitres: number | null } | { error: string } {
  if (!(ctx.loadQty > 0)) return { error: "The batch has no quantity." };
  const litres = ctx.mediumRatio && ctx.mediumRatio > 0 ? roundQty(ctx.loadQty * ctx.mediumRatio) : null;
  const out: ScaledLine[] = [];
  for (const [i, l] of lines.entries()) {
    const it = items.get(l.itemId);
    if (!it) return { error: `Line ${i + 1}: that item no longer exists.` };
    let raw: number, rawUom: string | null;
    if (l.basis === "pct_weight") {
      if (!ctx.loadUom) return { error: "The batch's unit is not known, so a percentage of its weight cannot be turned into a quantity. Set a batch unit on the machine." };
      raw = (l.amount / 100) * ctx.loadQty; rawUom = ctx.loadUom;
    } else if (l.basis === "per_litre") {
      if (litres == null) return { error: `${it.name}: an amount per litre needs the formula's medium ratio.` };
      raw = l.amount * litres; rawUom = l.unit || it.baseUom;
    } else return { error: `Line ${i + 1}: unknown basis.` };
    let qty = raw;
    if (rawUom && it.baseUom && rawUom !== it.baseUom) {
      const c = convert(raw, rawUom, it.baseUom);
      if (!c.ok) return { error: `${it.name}: ${rawUom} cannot be converted to its stock unit ${it.baseUom}.` };
      qty = c.qty;
    } else if (!it.baseUom && rawUom) {
      return { error: `${it.name} has no stock unit set.` };
    }
    out.push({
      itemId: l.itemId, itemName: it.name, step: l.step?.trim() || null, basis: l.basis as Basis, amount: l.amount, unit: l.unit ?? null,
      sortOrder: l.sortOrder ?? i, qty: roundQty(qty), baseUom: it.baseUom, note: l.note ?? null,
    });
  }
  return { lines: out, mediumLitres: litres };
}

export type FormulaSnapshot = {
  formulaId: string; code: string; version: number; name: string; loadQty: number; loadUom: string | null;
  mediumRatio: number | null; mediumLitres: number | null; takenAt: string; lines: ScaledLine[];
};

/** Ingredient lines grouped into their steps, steps in the order they first appear, lines by sort order. */
export function groupBySteps<T extends { step: string | null; sortOrder: number }>(lines: T[]): { step: string | null; lines: T[] }[] {
  const sorted = [...lines].sort((a, b) => a.sortOrder - b.sortOrder);
  const groups: { step: string | null; lines: T[] }[] = [];
  for (const l of sorted) {
    const g = groups.find(x => x.step === l.step);
    if (g) g.lines.push(l); else groups.push({ step: l.step, lines: [l] });
  }
  return groups;
}

export const nextVersion = (versions: number[]) => (versions.length ? Math.max(...versions) : 0) + 1;

/** Why a formula cannot go on a load (status, customer), or null. */
export function attachError(f: { status: string; partyId: string | null; code: string; version: number }, load: { status: string; ownerPartyId: string | null }): string | null {
  if (f.status !== "Approved") return `${f.code} v${f.version} is ${f.status.toLowerCase()}; only an approved formula can be used on a batch.`;
  if (load.status !== "Planned") return "A formula can only be set on a batch that has not started.";
  if (f.partyId && load.ownerPartyId !== f.partyId) return `${f.code} v${f.version} belongs to a different customer than this batch.`;
  return null;
}
