/**
 * Reports on finished machine loads: the pure rules. Client-safe, no db, no ledger. Industry-neutral (a dye house, a coater, a
 * blender, a plater: loads go through machines, some are formula-driven, some are run again). The only money here is the cost of the
 * ingredients a load used up (home currency, read from the load, never worked out here).
 *
 *  - Everything is added per unit of measure: quantities in kg and in metres are never summed together.
 *  - Loss is weighted (total lost over total put in), never an average of percentages, so a big load counts as a big load.
 *  - Throughput is the quantity that came out per hour the machine ran. A load with no recorded run time adds quantity but no hours, so it
 *    cannot inflate throughput by being counted as instant.
 *  - A re-run is a load too (it used the machine and made its own loss), but its rate is measured against first-time loads: "how many
 *    first-time loads had to be run again, and why".
 */

import { RERUN_REASONS } from "@/lib/dyeing/loss";

const round = (n: number, d = 6) => Math.round((n + Number.EPSILON) * 10 ** d) / 10 ** d;

export type LoadFact = {
  id: string;
  workCentreId: string; machine: string; maxLoad: number | null; uom: string | null;
  customerId: string | null; customerName: string | null;
  /** The formula's code and a reference for display, or null when the load had none. */
  formulaCode: string | null; formulaLabel: string | null;
  /** Why it was run again; null for a first-time load. */
  rerunReason: string | null;
  inQty: number; outQty: number;
  /** Hours the machine ran this load, when both times are recorded. */
  hours: number | null;
  downtimeMinutes: number;
  /** What the dyes and chemicals it used up cost, when they have been used up; null otherwise. */
  ingredientCost?: number | null;
  /** What it cost to RUN the load (machine labour and overhead for its hours, plus utilities), when that has been worked out; null otherwise. */
  serviceCost?: number | null;
};

export type GroupRow = {
  key: string; label: string; sub: string | null; uom: string;
  loads: number; firstTime: number; reruns: number; rerunPct: number | null;
  inQty: number; outQty: number; lossQty: number; lossPct: number | null;
  hours: number; throughput: number | null; avgLoadFactor: number | null; downtimeMinutes: number;
  /** Cost of the ingredients used up by these loads, and that cost per unit that came out of the loads it is known for. */
  ingredientCost: number; costPerUnit: number | null;
  /** Cost to run these loads, and everything (ingredients + cost to run) per unit out, over the loads whose cost to run is known. */
  serviceCost: number; totalCostPerUnit: number | null;
};

export type Dimension = "machine" | "formula" | "customer";
const keyOf: Record<Dimension, (f: LoadFact) => { key: string; label: string; sub: string | null }> = {
  machine: f => ({ key: f.workCentreId, label: f.machine, sub: null }),
  formula: f => (f.formulaCode ? { key: f.formulaCode, label: f.formulaCode, sub: f.formulaLabel } : { key: "", label: "No formula", sub: null }),
  customer: f => (f.customerId ? { key: f.customerId, label: f.customerName ?? "Customer", sub: null } : { key: "", label: "Our own stock", sub: null }),
};

/** A run shorter than this is a Start and Finish pressed one after the other, not a machine run. */
export const MIN_RUN_MS = 60_000;

/**
 * Hours between two instants when both are known, in order and at least a minute apart, else null. A load with no
 * believable run time adds its quantity but no hours, so a few seconds cannot report tens of thousands of kg an hour.
 */
export function hoursBetween(start: Date | string | null | undefined, end: Date | string | null | undefined): number | null {
  if (!start || !end) return null;
  const ms = new Date(end).getTime() - new Date(start).getTime();
  return Number.isFinite(ms) && ms >= MIN_RUN_MS ? ms / 3_600_000 : null;
}

/** Group loads by machine, formula or customer, one row per group and unit of measure, most quantity first. */
export function summarise(facts: LoadFact[], by: Dimension): GroupRow[] {
  const acc = new Map<string, GroupRow & { lfSum: number; lfN: number; timedOut: number; costedOut: number; servicedOut: number; servicedIngredients: number }>();
  for (const f of facts) {
    const g = keyOf[by](f);
    const uom = f.uom ?? "";
    const id = `${g.key}|${uom}`;
    const r = acc.get(id) ?? { key: g.key, label: g.label, sub: g.sub, uom, loads: 0, firstTime: 0, reruns: 0, rerunPct: null, inQty: 0, outQty: 0, lossQty: 0, lossPct: null, hours: 0, throughput: null, avgLoadFactor: null, downtimeMinutes: 0, lfSum: 0, lfN: 0, timedOut: 0, ingredientCost: 0, costPerUnit: null, costedOut: 0, serviceCost: 0, totalCostPerUnit: null, servicedOut: 0, servicedIngredients: 0 };
    r.loads++;
    if (f.rerunReason) r.reruns++; else r.firstTime++;
    r.inQty = round(r.inQty + f.inQty); r.outQty = round(r.outQty + f.outQty);
    // Throughput divides by hours, so its quantity must be the quantity of the loads those hours belong to.
    if (f.hours != null) { r.hours = round(r.hours + f.hours, 4); r.timedOut = round(r.timedOut + f.outQty); }
    // Cost per unit is over the loads whose cost is known: a load with no formula adds no cost and must not dilute it.
    if (f.ingredientCost != null) { r.ingredientCost = round(r.ingredientCost + f.ingredientCost, 4); r.costedOut = round(r.costedOut + f.outQty); }
    // The total per unit is over the loads whose cost to run is known, with the ingredients THOSE loads used, so the two halves match.
    if (f.serviceCost != null) {
      r.serviceCost = round(r.serviceCost + f.serviceCost, 4); r.servicedOut = round(r.servicedOut + f.outQty);
      r.servicedIngredients = round(r.servicedIngredients + (f.ingredientCost ?? 0), 4);
    }
    r.downtimeMinutes += f.downtimeMinutes;
    if (f.maxLoad && f.maxLoad > 0 && f.inQty > 0) { r.lfSum += f.inQty / f.maxLoad; r.lfN++; }
    acc.set(id, r);
  }
  return [...acc.values()].map(({ lfSum, lfN, timedOut, costedOut, servicedOut, servicedIngredients, ...r }) => {
    const lossQty = round(r.inQty - r.outQty);
    return {
      ...r, lossQty, lossPct: r.inQty > 0 ? round((lossQty / r.inQty) * 100, 4) : null,
      rerunPct: r.firstTime > 0 ? round((r.reruns / r.firstTime) * 100, 2) : null,
      throughput: r.hours > 0 ? round(timedOut / r.hours, 4) : null,
      costPerUnit: costedOut > 0 ? round(r.ingredientCost / costedOut, 4) : null,
      totalCostPerUnit: servicedOut > 0 ? round((servicedIngredients + r.serviceCost) / servicedOut, 4) : null,
      avgLoadFactor: lfN > 0 ? round((lfSum / lfN) * 100, 2) : null,
    };
  }).sort((a, b) => b.outQty - a.outQty || a.label.localeCompare(b.label));
}

export type ReasonRow = { reason: string; label: string; loads: number; qty: number; uoms: string[]; pctOfFirstTime: number | null };

/** Re-runs by reason: how many loads, how much they took in, and the share of first-time loads that had to be run again for that reason. */
export function rerunByReason(facts: LoadFact[]): ReasonRow[] {
  const firstTime = facts.filter(f => !f.rerunReason).length;
  const by = new Map<string, { loads: number; qty: number; uoms: Set<string> }>();
  for (const f of facts) {
    if (!f.rerunReason) continue;
    const r = by.get(f.rerunReason) ?? { loads: 0, qty: 0, uoms: new Set<string>() };
    r.loads++; r.qty = round(r.qty + f.inQty); if (f.uom) r.uoms.add(f.uom);
    by.set(f.rerunReason, r);
  }
  return [...by.entries()].map(([reason, r]) => ({
    reason, label: (RERUN_REASONS as Record<string, string>)[reason] ?? reason, loads: r.loads, qty: r.qty, uoms: [...r.uoms].sort(),
    pctOfFirstTime: firstTime > 0 ? round((r.loads / firstTime) * 100, 2) : null,
  })).sort((a, b) => b.loads - a.loads || a.label.localeCompare(b.label));
}

/** What the whole period came to, per unit: how many loads, how much in and out, and the overall re-run rate. */
export function overall(facts: LoadFact[]) {
  const rows = summarise(facts.map(f => ({ ...f, workCentreId: "all", machine: "All" })), "machine");
  const firstTime = facts.filter(f => !f.rerunReason).length;
  return { loads: facts.length, firstTime, reruns: facts.length - firstTime, rerunPct: firstTime > 0 ? round(((facts.length - firstTime) / firstTime) * 100, 2) : null, perUnit: rows };
}

const COST_KEYS = new Set(["ingredientCost", "costPerUnit", "serviceCost", "totalCostPerUnit", "reworkCost"]);
/** The same report with every cost taken out, at any depth. */
export function withoutCosts<T>(value: T): T {
  if (Array.isArray(value)) return value.map(withoutCosts) as T;
  if (!value || typeof value !== "object" || value instanceof Date) return value;
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, COST_KEYS.has(k) ? null : withoutCosts(v)])) as T;
}
