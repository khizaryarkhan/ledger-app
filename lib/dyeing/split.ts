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
  if (max != null && min != null && min > max) return { loads: [], warnings: ["The smallest batch is larger than the largest batch on this machine. Fix the machine first."] };

  const n = max == null ? 1 : Math.max(1, Math.ceil(roundQty(t / max) - QTY_EPSILON));
  const even = roundQty(t / n);
  const loads = Array.from({ length: n }, () => even);
  loads[n - 1] = roundQty(t - even * (n - 1));   // exact total, whatever the rounding did

  if (min != null) {
    const short = loads.filter(q => q + QTY_EPSILON < min).length;
    if (short) {
      warnings.push(n === 1
        ? `${t} is below this machine's smallest batch of ${min}. It can still run as a short batch, or be combined with another lot.`
        : `${short} of the ${n} batches fall below the smallest batch of ${min}. Combine this with another lot of the same kind, or accept short batches.`);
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
  if (!loads.length) return { errors: ["Add at least one batch."], warnings };
  let sum = 0;
  loads.forEach((l, i) => {
    const name = l.label || `Batch ${i + 1}`;
    const q = roundQty(l.qty);
    if (!(q > QTY_EPSILON)) { errors.push(`${name}: the quantity must be more than zero.`); return; }
    sum = roundQty(sum + q);
    const max = lim(l.limits.max), min = lim(l.limits.min);
    if (max != null && q > max + QTY_EPSILON) errors.push(`${name}: ${q} is over this machine's largest batch of ${max}.`);
    if (min != null && q + QTY_EPSILON < min) warnings.push(`${name}: ${q} is below the smallest batch of ${min} (a short batch).`);
  });
  if (Math.abs(sum - roundQty(total)) > QTY_EPSILON) {
    errors.push(`The batches add up to ${sum} but ${roundQty(total)} is being split. They must match exactly.`);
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

export type PlanMode = "even" | "fill" | "apart";
export interface PlannedLoad { qty: number; /** Draw only from this lot (mode "apart"); null = oldest first across all lots. */ lotId: string | null }

/**
 * Full loads first: as many full loads as fit, then one remainder. If the remainder would be a sliver under the
 * smallest load, the last full load and the remainder are shared evenly instead, so no load is a sliver.
 */
export function suggestFill(total: number, limits: LoadLimits): SuggestedSplit {
  const t = roundQty(total);
  if (!(t > QTY_EPSILON)) return { loads: [], warnings: ["Nothing to split."] };
  const max = lim(limits.max), min = lim(limits.min);
  if (max == null) return suggestSplit(t, limits);
  if (min != null && min > max) return suggestSplit(t, limits);
  const n = Math.max(1, Math.ceil(roundQty(t / max) - QTY_EPSILON));
  const loads: number[] = Array.from({ length: n - 1 }, () => max);
  loads.push(roundQty(t - max * (n - 1)));
  const warnings: string[] = [];
  const last = loads[loads.length - 1];
  if (n > 1 && min != null && last + QTY_EPSILON < min) {
    const pair = roundQty(max + last), half = roundQty(pair / 2);
    loads.splice(n - 2, 2, half, roundQty(pair - half));
  }
  if (min != null) {
    const short = loads.filter(q => q + QTY_EPSILON < min).length;
    if (short) warnings.push(`${short} batch${short === 1 ? " falls" : "s fall"} below the smallest batch of ${min}. Combine with another lot of the same kind, or accept a short batch.`);
  }
  return { loads, warnings };
}

/**
 * Work out loads for lots in one of three ways. "even": the fewest loads, as even as possible, across all the lots
 * together (lots are COMBINED to fill loads). "fill": full loads first, then a remainder. "apart": each lot is
 * planned on its own and never shares a load with another (keeps identity, for example one shade or one batch).
 */
export function planByMode(mode: PlanMode, lots: LotSlice[], limits: LoadLimits): { loads: PlannedLoad[]; warnings: string[] } {
  const usable = lots.filter(l => roundQty(l.free) > QTY_EPSILON);
  if (mode === "apart") {
    const loads: PlannedLoad[] = [], warnings: string[] = [];
    for (const l of usable) {
      const s = suggestSplit(l.free, limits);
      s.loads.forEach(q => loads.push({ qty: q, lotId: l.lotId }));
      warnings.push(...s.warnings);
    }
    return { loads, warnings: [...new Set(warnings)] };
  }
  const total = roundQty(usable.reduce((s, l) => s + l.free, 0));
  const s = mode === "fill" ? suggestFill(total, limits) : suggestSplit(total, limits);
  return { loads: s.loads.map(q => ({ qty: q, lotId: null })), warnings: s.warnings };
}

/**
 * Decide which lots feed each load. A load with a lot named draws only from that lot; the rest draw oldest first
 * from whatever is still free (lots in the order given). Returns null when the lots cannot cover the loads.
 */
export function assignSources(loads: PlannedLoad[], lots: LotSlice[]): LoadSource[][] | null {
  const left = new Map(lots.map(l => [l.lotId, roundQty(l.free)]));
  if (loads.some(x => x.lotId && !left.has(x.lotId))) return null;
  const out: (LoadSource[] | null)[] = loads.map(() => null);
  for (const l of lots) {
    const idx = loads.flatMap((x, i) => (x.lotId === l.lotId ? [i] : []));
    if (!idx.length) continue;
    const r = fillLoadsFromLots(idx.map(i => loads[i].qty), [{ lotId: l.lotId, free: left.get(l.lotId)! }]);
    if (!r) return null;
    idx.forEach((i, k) => { out[i] = r[k]; });
    left.set(l.lotId, roundQty(left.get(l.lotId)! - idx.reduce((s, i) => s + loads[i].qty, 0)));
  }
  const rest = loads.flatMap((x, i) => (out[i] ? [] : [i]));
  const r2 = fillLoadsFromLots(rest.map(i => loads[i].qty), lots.map(l => ({ lotId: l.lotId, free: left.get(l.lotId)! })));
  if (!r2) return null;
  rest.forEach((i, k) => { out[i] = r2[k]; });
  return out as LoadSource[][];
}

/** Load factor as a fraction of the machine's largest load, or null when it has no limit. */
export function loadFactor(qty: number, max: number | null): number | null {
  const m = lim(max);
  return m == null ? null : Math.round((qty / m) * 10000) / 10000;
}

/**
 * Whether a machine already has every one of its identical units running. A centre runs at most `units` loads
 * at once (a missing or non-positive count is one machine), so starting another would book one winch twice.
 */
export function machineIsFull(running: number, units: number | null | undefined): boolean {
  const u = Number.isFinite(Number(units)) && Number(units) >= 1 ? Math.floor(Number(units)) : 1;
  return running >= u;
}
