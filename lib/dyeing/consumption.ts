/**
 * Using up a load's dyes and chemicals: the rules. Pure and client-safe. The ledger half is
 * lib/accounting/load-ingredients.ts, because nothing in lib/dyeing may import the ledger or a poster.
 *
 * A load that carries a formula holds the quantities worked out for it and frozen (formula_snapshot). When the load is
 * finished those quantities are issued from OUR OWN stock at lot cost, and the cost is booked: stock out, cost of the
 * item in. The customer's fabric is never an ingredient here: its lots are not ours and are never offered to the issue.
 */

import { QTY_EPSILON, roundQty, round2 } from "@/lib/inventory/round";

export type Usage = { itemId: string; itemName: string; qty: number; baseUom: string | null };

type SnapLine = { itemId?: string; itemName?: string; qty?: number; baseUom?: string | null };

/** What to use up: the frozen quantities, one row per item (a dye used in two steps is one issue), nothing at or below zero. */
export function usageFromSnapshot(snap: { lines?: SnapLine[] } | null | undefined): Usage[] {
  const by = new Map<string, Usage>();
  for (const l of snap?.lines ?? []) {
    const q = Number(l.qty);
    if (!l.itemId || !(q > QTY_EPSILON)) continue;
    const cur = by.get(l.itemId);
    if (cur) cur.qty = roundQty(cur.qty + q);
    else by.set(l.itemId, { itemId: l.itemId, itemName: l.itemName ?? "Ingredient", qty: roundQty(q), baseUom: l.baseUom ?? null });
  }
  return [...by.values()];
}

/** Why a load's ingredients cannot be used up now, or null. */
export function consumeBlocker(b: { status: string; consumedAt: unknown; formulaId: string | null; usageCount: number }): string | null {
  if (b.consumedAt) return "This load's ingredients have already been used up.";
  if (!b.formulaId) return "This load has no formula, so there are no ingredients to use up.";
  if (b.status !== "Done") return "Finish the load first: its ingredients are used up when it is finished.";
  if (b.usageCount === 0) return "The formula on this load has no ingredient quantities to use up.";
  return null;
}

export type CostLine = { itemName: string; cost: number; costAccountId: string; stockAccountId: string };
export type EntryLine = { accountId: string; debit?: number; credit?: number; description: string };

/**
 * The entry for the cost of the ingredients: per item, debit the item's cost account and credit its stock account, in whole
 * cents. An item whose cost rounds to nothing posts nothing (a free sample of dye has no cost to book).
 */
export function ingredientEntryLines(rows: CostLine[], batchNo: string | null): EntryLine[] {
  const out: EntryLine[] = [];
  for (const r of rows) {
    const amount = round2(r.cost);
    if (!(amount >= 0.005)) continue;
    const description = `${batchNo ?? "Load"} ingredients: ${r.itemName}`;
    out.push({ accountId: r.costAccountId, debit: amount, description });
    out.push({ accountId: r.stockAccountId, credit: amount, description });
  }
  return out;
}

/** Ingredient cost per unit that came out, or null when nothing came out. */
export function costPerUnitOut(cost: number, outQty: number): number | null {
  return outQty > 0 ? Math.round((cost / outQty) * 10000) / 10000 : null;
}
