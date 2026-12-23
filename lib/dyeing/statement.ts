/**
 * Customer stock statement and goods-in-process: the pure rules. Client-safe, no db, no ledger, no money. Industry-neutral.
 *
 * A statement answers, for ONE customer and a period, "what did you hold of mine, what came in, what went out, what was lost, and what
 * do you still hold?", in quantity and lot numbers only (the goods are the customer's: nothing here is a value of ours).
 *
 *   closing = opening + received + rework returned + converted (net re-lot / merge) + other  -  delivered  -  process loss  -  rework loss
 *
 * Delivering frees a lot by what went out PLUS the lot's share of the process loss, so the loss column is that share and the two
 * columns together are exactly what the lot gave up. `balances` says whether a row adds up, so a statement that does not is flagged
 * instead of shown as if it were right.
 *
 * Goods in process split the quantity still held on a lot by where it is in the work: not yet loaded, planned, running, or finished and
 * waiting to be handed back. It uses the same hold rule machine loads use, so the two cannot disagree.
 */

import { roundQty } from "@/lib/inventory/round";

export type LotMovementSums = {
  lotId: string;
  /** Held at the start of the period (movements before it). */
  opening: number;
  /** Quantity received in the period. */
  received: number;
  /** Net quantity converted in or out by re-lots and merges. */
  converted: number;
  /** Any other movement of the lot in the period (should be zero for customer goods; shown, never hidden). */
  other: number;
  /** What delivered goods took off the lot in the period (positive number: out plus the loss share). */
  released: number;
  /** What was actually handed back in the period (positive number). */
  deliveredOut: number;
  /** Goods the customer sent back for rework in the period. */
  rework?: number;
  /** The part of `released` and `deliveredOut` that was rework handed back again. */
  reworkReleased?: number;
  reworkOut?: number;
};

export type StatementRow = LotMovementSums & { rework: number; loss: number; reworkLoss: number; closing: number; balances: boolean };

/** One lot's line. The loss is the part of the released quantity that was not handed back; a gain cannot show as a negative loss here. */
export function statementRow(m: LotMovementSums, heldNow?: number | null): StatementRow {
  const delivered = roundQty(Math.min(m.deliveredOut, m.released));
  const rework = m.rework ?? 0;
  // Rework wastage is kept apart from first-pass wastage.
  const reworkLoss = roundQty(Math.max(0, (m.reworkReleased ?? 0) - (m.reworkOut ?? 0)));
  const loss = roundQty(Math.max(0, m.released - delivered - reworkLoss));
  // Anything released beyond what the lines explain still leaves the lot, so it stays in the arithmetic as loss.
  const closing = roundQty(m.opening + m.received + rework + m.converted + m.other - m.released);
  const balances = heldNow == null ? true : Math.abs(closing - heldNow) < 1e-5;
  return { ...m, deliveredOut: delivered, rework, loss, reworkLoss, closing, balances };
}

export type StatementTotals = { uom: string; opening: number; received: number; converted: number; other: number; delivered: number; loss: number; closing: number; rework: number; reworkLoss: number };

/** Totals per unit of measure: quantities in kg and in metres are never added together. */
export function totalsByUom(rows: (StatementRow & { uom: string | null })[]): StatementTotals[] {
  const by = new Map<string, StatementTotals>();
  for (const r of rows) {
    const u = r.uom ?? "";
    const t = by.get(u) ?? { uom: u, opening: 0, received: 0, converted: 0, other: 0, delivered: 0, loss: 0, closing: 0, rework: 0, reworkLoss: 0 };
    t.opening = roundQty(t.opening + r.opening); t.received = roundQty(t.received + r.received); t.converted = roundQty(t.converted + r.converted);
    t.other = roundQty(t.other + r.other); t.delivered = roundQty(t.delivered + r.deliveredOut); t.loss = roundQty(t.loss + r.loss); t.closing = roundQty(t.closing + r.closing);
    t.rework = roundQty(t.rework + r.rework); t.reworkLoss = roundQty(t.reworkLoss + r.reworkLoss);
    by.set(u, t);
  }
  return [...by.values()];
}

/** A row worth showing: it held, received, moved or released something. A lot untouched and empty in the period is left out. */
export const isActive = (r: StatementRow) => [r.opening, r.received, r.rework, r.converted, r.other, r.released, r.closing].some(v => Math.abs(v) > 1e-9);

/** Why a statement period is not usable, or null. Dates are literal YYYY-MM-DD strings. */
export function periodError(from: unknown, to: unknown, isDay: (v: unknown) => boolean): string | null {
  if (!isDay(from) || !isDay(to)) return "Give both dates as real days (YYYY-MM-DD).";
  if (String(from) > String(to)) return "The start date is after the end date.";
  return null;
}

export type InProcessFacts = {
  /** Quantity still held on the lot. */
  remaining: number;
  /** In loads that are planned / running (first-time loads only: a re-run reprocesses goods the original already holds). */
  planned: number; running: number;
  /** Loaded in loads that are finished, and what deliveries have already freed from the lot. */
  finishedLoaded: number; released: number;
};
export type InProcess = { awaiting: number; planned: number; running: number; finished: number; unexplained: number };

/**
 * Where the goods still held on a lot are. Finished = loaded in finished loads, less what deliveries already freed (it is both the
 * goods waiting to be handed back and their share of the loss). Whatever is left is awaiting processing. If the parts add up to more
 * than is held, the surplus is reported as `unexplained` rather than hidden: it means the records disagree and someone should look.
 */
export function inProcess(f: InProcessFacts): InProcess {
  const planned = roundQty(Math.max(0, f.planned)), running = roundQty(Math.max(0, f.running));
  const finished = roundQty(Math.max(0, f.finishedLoaded - f.released));
  const explained = roundQty(planned + running + finished);
  const awaiting = roundQty(Math.max(0, f.remaining - explained));
  const unexplained = roundQty(Math.max(0, explained - f.remaining));
  return { awaiting, planned, running, finished, unexplained };
}
