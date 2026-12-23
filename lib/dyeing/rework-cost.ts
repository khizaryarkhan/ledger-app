/**
 * Cost of rework (pure): what was spent doing work twice, split into our own (re-dyes and top-ups) and goods the
 * customer sent back (by whose fault). Costs are ingredients plus cost to run, as recorded on each batch.
 */

export type ReworkBatch = {
  rerun: boolean;                       // run again inside the dyehouse
  returned: boolean;                    // goods the customer sent back
  fault: string | null;                 // review | dyer | exporter, for returns
  charge: boolean;
  ingredientCost: number | null;
  serviceCost: number | null;
  topUpCost: number;                    // the part of ingredientCost added at the bath
  topUps: number;                       // how many additions
};

const money = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
export type CostLine = { batches: number; cost: number; uncosted: number };
const spent = (b: ReworkBatch) => (b.ingredientCost ?? 0) + (b.serviceCost ?? 0);
const lineOf = (rows: ReworkBatch[]): CostLine => ({
  batches: rows.length,
  cost: money(rows.reduce((s, b) => s + spent(b), 0)),
  uncosted: rows.filter(b => b.ingredientCost == null || b.serviceCost == null).length,
});

export function reworkCost(batches: ReworkBatch[]) {
  // A re-dye and a return are counted whole, so top-ups are added only from first-time batches.
  const topped = batches.filter(b => !b.rerun && !b.returned && b.topUps > 0);
  const topUps = { batches: topped.length, uncosted: topped.filter(b => b.ingredientCost == null).length, additions: topped.reduce((s, b) => s + b.topUps, 0), cost: money(topped.reduce((s, b) => s + b.topUpCost, 0)) };
  const returns = batches.filter(b => b.returned);
  const dyer = lineOf(returns.filter(b => b.fault === "dyer"));
  const exporter = lineOf(returns.filter(b => b.fault === "exporter"));
  const undecided = lineOf(returns.filter(b => b.fault !== "dyer" && b.fault !== "exporter"));
  const redo = lineOf(batches.filter(b => b.rerun && !b.returned));
  const total = money(batches.reduce((s, b) => s + spent(b), 0));
  const preventable = money(redo.cost + topUps.cost + dyer.cost);
  return {
    total, redo, topUps, dyer, exporter, undecided,
    charged: lineOf(returns.filter(b => b.fault === "exporter" && b.charge)),
    preventable, preventablePct: total > 0 ? Math.round((preventable / total) * 1000) / 10 : null,
  };
}

/** The cost of what was added at the bath: each item's share of what that batch issued of it. */
export function topUpCost(additions: { itemId: string; qty: number }[], issued: { itemId: string; qty: number; cost: number }[]): number {
  const added = new Map<string, number>();
  for (const a of additions) added.set(a.itemId, (added.get(a.itemId) ?? 0) + a.qty);
  let total = 0;
  for (const [itemId, qty] of added) {
    const mine = issued.filter(i => i.itemId === itemId);
    const out = mine.reduce((s, i) => s + Math.abs(i.qty), 0);
    if (out > 0) total += (mine.reduce((s, i) => s + Math.abs(i.cost), 0) * Math.min(qty, out)) / out;
  }
  return money(total);
}
