/**
 * Margin on the work done for a customer: the rules. Pure and client-safe, no database, no ledger.
 *
 *   margin = revenue invoiced - credits for process loss - the cost of the work that revenue paid for
 *
 * Revenue is the net amount of the invoice lines tied to a load's deliveries. A delivery line is billed whole and once, so a load is billed
 * in whole delivery lines; the share of its OUTPUT that has been invoiced says how much of its cost the revenue has paid for. Counting a
 * load's whole cost against half its revenue would make a half-billed load look like a loss, so cost is recognised in that proportion and the
 * rest is reported as work not yet invoiced. A load and its re-runs are one job: goods are billed when
 * delivered, out of whichever of them they came, so every load of the job carries the share of the JOB's final output that was invoiced. The
 * margin therefore carries the cost of doing the job twice. Returned goods reworked follow the job they came from.
 *
 * A load whose cost has not been worked out (no formula costing and no cost to run) is counted and named: a margin built on it would be
 * overstated, and a figure that looks complete when it is not is worse than a gap.
 */

import { roundQty } from "@/lib/inventory/round";

const money = (n: number) => Math.round((n + Number.EPSILON) * 1e4) / 1e4;

export type MarginLoad = {
  loadId: string; customerId: string;
  /** What came out of this load, and the cost recorded on it (null = not worked out). */
  outQty: number; ingredientCost: number | null; serviceCost: number | null;
  /** The net amount invoiced on this load's own delivery lines . */
  revenue: number;
  /** The job this load belongs to (its first load and every re-run): the final output, and how much of it has been invoiced. */
  rootOutQty: number; rootInvoicedOut: number;
  /** Rework of returned goods: its cost is shown apart as well as counted. */
  rework?: boolean;
};

export type MarginRow = {
  customerId: string; loads: number;
  revenue: number; credits: number; cost: number; margin: number; marginPct: number | null;
  /** Cost of work not invoiced yet (so not in the margin), and loads whose cost was never worked out. */
  unbilledCost: number; uncostedLoads: number;
  /** The part of `cost` that was rework of returned goods. */
  reworkCost: number;
};

/**
 * What a job finally puts out: the first load's output, with each finished re-run's input replaced by its output. A re-run still planned or
 * running has not changed the figure yet.
 */
export function jobOutput(firstOut: number, reruns: { took: number; out: number | null }[]): number {
  return roundQty(reruns.reduce((s, r) => (r.out == null ? s : s - r.took + r.out), firstOut));
}

/** The share of a load's output that has been invoiced, 0 to 1. */
export function billedFraction(outQty: number, invoicedOut: number): number {
  if (!(outQty > 0)) return 0;
  return Math.max(0, Math.min(1, roundQty(invoicedOut) / roundQty(outQty)));
}

export function summariseMargin(loads: MarginLoad[], credits: Map<string, number> = new Map()): MarginRow[] {
  const by = new Map<string, MarginRow>();
  const row = (customerId: string): MarginRow => {
    let r = by.get(customerId);
    if (!r) { r = { customerId, loads: 0, revenue: 0, credits: 0, cost: 0, margin: 0, marginPct: null, unbilledCost: 0, uncostedLoads: 0, reworkCost: 0 }; by.set(customerId, r); }
    return r;
  };
  for (const l of loads) {
    const r = row(l.customerId);
    const total = (l.ingredientCost ?? 0) + (l.serviceCost ?? 0);
    const f = billedFraction(l.rootOutQty, l.rootInvoicedOut);
    r.loads++;
    r.revenue = money(r.revenue + l.revenue);
    r.cost = money(r.cost + total * f);
    if (l.rework) r.reworkCost = money(r.reworkCost + total * f);
    r.unbilledCost = money(r.unbilledCost + total * (1 - f));
    if (l.ingredientCost == null && l.serviceCost == null) r.uncostedLoads++;
  }
  for (const [customerId, amount] of credits) { const r = row(customerId); r.credits = money(r.credits + amount); }
  return [...by.values()].map(r => {
    const margin = money(r.revenue - r.credits - r.cost);
    const net = r.revenue - r.credits;
    return { ...r, margin, marginPct: net > 0 ? Math.round((margin / net) * 10000) / 100 : null };
  }).sort((a, b) => b.revenue - a.revenue || a.customerId.localeCompare(b.customerId));
}

/** Add the customers' rows into one total for the organisation (rows are in one currency: the books' own). */
export function totalMargin(rows: MarginRow[]): Omit<MarginRow, "customerId"> {
  const t = rows.reduce((a, r) => ({
    loads: a.loads + r.loads, revenue: a.revenue + r.revenue, credits: a.credits + r.credits, cost: a.cost + r.cost,
    unbilledCost: a.unbilledCost + r.unbilledCost, uncostedLoads: a.uncostedLoads + r.uncostedLoads, reworkCost: a.reworkCost + r.reworkCost,
  }), { loads: 0, revenue: 0, credits: 0, cost: 0, unbilledCost: 0, uncostedLoads: 0, reworkCost: 0 });
  const margin = money(t.revenue - t.credits - t.cost);
  const net = t.revenue - t.credits;
  return { ...t, revenue: money(t.revenue), credits: money(t.credits), cost: money(t.cost), unbilledCost: money(t.unbilledCost), reworkCost: money(t.reworkCost), margin, marginPct: net > 0 ? Math.round((margin / net) * 10000) / 100 : null };
}
