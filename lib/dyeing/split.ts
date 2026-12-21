/**
 * Splitting a quantity into machine loads (docs/prd-toll-dyeing.md Phase 2). Pure: no database.
 *
 * A machine (work centre) may have a largest and a smallest load. A lot bigger than the largest load must be
 * run in several loads; pieces of several lots may share one load; a lot may feed several loads. Nothing here
 * moves stock: a load only PLANS quantity, and the lot's own balance is untouched until the work is recorded.
 *
 * Industry-neutral: the unit is whatever the lot is held in (kg for a dyehouse, litres for a blender, pieces
 * for a stamping press).
 */

import { roundQty, QTY_EPSILON } from "@/lib/inventory/round";

export interface LoadLimits {
  /** Largest load the machine takes. null / 0 = no limit. */
  max: number | null;
  /** Smallest worthwhile load. null / 0 = no minimum. */
  min: number | null;
}

export interface SuggestedSplit {
  loads: number[];
  warnings: string[];
}

const lim = (v: number | null | undefined) => (v != null && Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : null);

/**
 * The fewest loads that respect the largest load, then as even as possible, so no load is a sliver.
 * Loads add up to the total exactly (to 6dp): the rounding remainder goes on the last load.
 * A load under the minimum is never hidden: it is returned and named in `warnings`.
 */
export function suggestSplit(total: number, limits: LoadLimits): SuggestedSplit {
  const t = roundQty(total);
  const warnings: string[] = [];
  if (!(t > QTY_EPSILON)) return { loads: [], warnings: ["Nothing to split."] };
  const max = lim(limits.max), min = lim(limits.min);
  if (max != null && min != null && min > max) return { loads: [], warnings: ["The smallest load is larger than the largest load on this machine. Fix the machine first."] };

  const n = max == null ? 1 : Math.max(1, Math.ceil(roundQty(t / max) - QTY_EPSILON));
  const even = roundQty(t / n);
  const loads = Array.from({ length: n }, () => even);
  loads[n - 1] = roundQty(t - even * (n - 1));   // exact total, whatever the rounding did

  if (min != null) {
    const short = loads.filter(q => q + QTY_EPSILON < min).length;
    if (short) {
      warnings.push(n === 1
        ? `${t} is below this machine's smallest load of ${min}. It can still run as a short load, or be combined with another lot.`
        : `${short} of the ${n} loads fall below the smallest load of ${min}. Combine this with another lot of the same kind, or accept short loads.`);
    }
  }
  return { loads, warnings };
}

export interface LoadCheck {
  errors: string[];
  warnings: string[];
}

/** Check a planner's own loads against the lot total and the machine's limits (the planner may edit the suggestion). */
export function checkLoads(total: number, loads: { qty: number; limits: LoadLimits; label?: string }[]): LoadCheck {
  const errors: string[] = [], warnings: string[] = [];
  if (!loads.length) return { errors: ["Add at least one load."], warnings };
  let sum = 0;
  loads.forEach((l, i) => {
    const name = l.label || `Load ${i + 1}`;
    const q = roundQty(l.qty);
    if (!(q > QTY_EPSILON)) { errors.push(`${name}: the quantity must be more than zero.`); return; }
    sum = roundQty(sum + q);
    const max = lim(l.limits.max), min = lim(l.limits.min);
    if (max != null && q > max + QTY_EPSILON) errors.push(`${name}: ${q} is over this machine's largest load of ${max}.`);
    if (min != null && q + QTY_EPSILON < min) warnings.push(`${name}: ${q} is below the smallest load of ${min} (a short load).`);
  });
  if (Math.abs(sum - roundQty(total)) > QTY_EPSILON) {
    errors.push(`The loads add up to ${sum} but ${roundQty(total)} is being split. They must match exactly.`);
  }
  return { errors, warnings };
}

export interface LotSlice { lotId: string; free: number }
export interface LoadSource { lotId: string; qty: number }

/**
 * Fill loads, in order, from lots, in the order given (the caller sorts, normally oldest first). A load may take
 * pieces of several lots and a lot may feed several loads. Returns null when the lots cannot cover the loads.
 */
export function fillLoadsFromLots(loadQtys: number[], lots: LotSlice[]): LoadSource[][] | null {
  const left = lots.map(l => roundQty(l.free));
  let li = 0;
  const out: LoadSource[][] = [];
  for (const want of loadQtys) {
    let need = roundQty(want);
    const sources: LoadSource[] = [];
    while (need > QTY_EPSILON) {
      while (li < lots.length && left[li] <= QTY_EPSILON) li++;
      if (li >= lots.length) return null;
      const q = roundQty(Math.min(left[li], need));
      sources.push({ lotId: lots[li].lotId, qty: q });
      left[li] = roundQty(left[li] - q);
      need = roundQty(need - q);
    }
    out.push(sources);
  }
  return out;
}

/** Load factor as a fraction of the machine's largest load, or null when it has no limit. */
export function loadFactor(qty: number, max: number | null): number | null {
  const m = lim(max);
  return m == null ? null : Math.round((qty / m) * 10000) / 10000;
}
