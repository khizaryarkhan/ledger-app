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

/** The formula's quantities with what was added at the bath, one line per item. */
export function withAdditions(usage: Usage[], additions: unknown): Usage[] {
  const by = new Map(usage.map(u => [u.itemId, { ...u }]));
  for (const a of (Array.isArray(additions) ? additions : []) as { itemId: string; itemName?: string; qty: number; baseUom?: string | null }[]) {
    const q = Number(a.qty);
    if (!a.itemId || !(q > QTY_EPSILON)) continue;
    const cur = by.get(a.itemId);
    if (cur) cur.qty = roundQty(cur.qty + q);
    else by.set(a.itemId, { itemId: a.itemId, itemName: a.itemName ?? "Ingredient", qty: roundQty(q), baseUom: a.baseUom ?? null });
  }
  return [...by.values()];
}

/** Why a load's ingredients cannot be used up now, or null. */
export function consumeBlocker(b: { status: string; consumedAt: unknown; formulaId: string | null; usageCount: number; drained?: boolean; added?: boolean }): string | null {
  if (b.consumedAt) return "This batch's ingredients have already been used up.";
  if (!b.formulaId && !b.added) return "This batch has no formula, so there are no ingredients to use up.";
  if (b.status !== "Done" && !(b.status === "Running" && b.drained)) return "Finish the batch first: its ingredients are used up when it is finished.";
  if (b.usageCount === 0) return "The formula on this batch has no ingredient quantities to use up.";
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
    const description = `${batchNo ?? "Batch"} ingredients: ${r.itemName}`;
    out.push({ accountId: r.costAccountId, debit: amount, description });
    out.push({ accountId: r.stockAccountId, credit: amount, description });
  }
  return out;
}

/* ───────────────────────── what was actually weighed, and from which lots ───────────────────────── */

export type LotPick = { lotId: string; qty: number };
export type Weighing = { itemId: string; picks: LotPick[] };

/** A weighed quantity this far from the plan is flagged on the load's screen. A warning, never a block: the goods are already in the bath. */
export const VARIANCE_WARN_PCT = 10;

/** Weighed versus planned: the difference and its size as a share of the plan, or null for a plan of nothing. */
export function varianceOf(planned: number, actual: number): { delta: number; pct: number | null; warn: boolean } {
  const delta = roundQty(actual - planned);
  const pct = planned > QTY_EPSILON ? Math.round((delta / planned) * 10000) / 100 : null;
  return { delta, pct, warn: pct != null && Math.abs(pct) > VARIANCE_WARN_PCT };
}

export type LotOffer = { lotId: string; available: number; expiryDate: string | null; receivedDate: string | null };

/**
 * Suggest lots for a quantity: earliest expiry first (a lot with no expiry last), then oldest received, then by id so the same
 * stock always suggests the same lots. Takes what each lot can give. `short` is what no lot could cover.
 */
export function suggestPicks(need: number, lots: LotOffer[]): { picks: LotPick[]; short: number } {
  const key = (d: string | null) => d ?? "9999-12-31";
  const sorted = [...lots].filter(l => l.available > QTY_EPSILON).sort((a, b) =>
    key(a.expiryDate).localeCompare(key(b.expiryDate)) || key(a.receivedDate).localeCompare(key(b.receivedDate)) || a.lotId.localeCompare(b.lotId));
  const picks: LotPick[] = [];
  let left = roundQty(Math.max(0, need));
  for (const l of sorted) {
    if (left <= QTY_EPSILON) break;
    const take = roundQty(Math.min(l.available, left));
    picks.push({ lotId: l.lotId, qty: take });
    left = roundQty(left - take);
  }
  return { picks, short: left > QTY_EPSILON ? left : 0 };
}

const MAX_WEIGH_LINES = 60, MAX_WEIGH_PICKS = 60;

/**
 * Read a weighing from untrusted input: one entry per item, each lot once, positive quantities, rounded to the stock scale.
 * An item with no quantities left is dropped, so sending nothing for it means "use the plan". Returns an error in words, never throws.
 */
export function cleanWeighing(input: unknown): { lines: Weighing[] } | { error: string } {
  if (!Array.isArray(input)) return { error: "Send the weighed quantities as a list." };
  if (input.length > MAX_WEIGH_LINES) return { error: "That is too many ingredients at once." };
  const seen = new Set<string>(), lines: Weighing[] = [];
  for (const raw of input as any[]) {
    const itemId = typeof raw?.itemId === "string" ? raw.itemId : "";
    if (!itemId) return { error: "Every weighed ingredient needs its item." };
    if (seen.has(itemId)) return { error: "An ingredient is listed twice. Put all its lots under one entry." };
    seen.add(itemId);
    if (!Array.isArray(raw.picks)) return { error: "Every weighed ingredient needs its lots." };
    if (raw.picks.length > MAX_WEIGH_PICKS) return { error: "That is too many lots for one ingredient." };
    const lots = new Set<string>(), picks: LotPick[] = [];
    for (const p of raw.picks) {
      const lotId = typeof p?.lotId === "string" ? p.lotId : "";
      const q = Number(p?.qty);
      if (!lotId) return { error: "Every weighed quantity needs its lot." };
      if (!Number.isFinite(q) || q < 0) return { error: "A weighed quantity must be a number, zero or more." };
      if (lots.has(lotId)) return { error: "A lot is listed twice for the same ingredient." };
      lots.add(lotId);
      const rq = roundQty(q);
      if (rq > QTY_EPSILON) picks.push({ lotId, qty: rq });
    }
    if (picks.length) lines.push({ itemId, picks });
  }
  return { lines };
}

/** The quantity to use up for an item: what was weighed when it was, else the plan. */
export function quantityToUse(planned: number, weighing: Weighing | undefined): number {
  return weighing?.picks.length ? roundQty(weighing.picks.reduce((s, p) => s + p.qty, 0)) : planned;
}

/** Ingredient cost per unit that came out, or null when nothing came out. */
export function costPerUnitOut(cost: number, outQty: number): number | null {
  return outQty > 0 ? Math.round((cost / outQty) * 10000) / 10000 : null;
}
