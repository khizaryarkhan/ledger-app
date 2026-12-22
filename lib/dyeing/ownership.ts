/**
 * Customer-owned stock and re-lotting — the pure rules (docs/prd-toll-dyeing.md, Phase 1).
 *
 * Industry-neutral on purpose: a toll processor, a contract manufacturer or a warehouse may all hold goods
 * a customer owns, and any manufacturer may turn a supplier's lot into its own internal lots. This file is
 * the single answer to "may this lot be touched by this operation?" and "is this receipt / re-lot valid?",
 * used by the issue planner, the lot pickers and the forms alike.
 *
 * Customer-owned stock is real and tracked to the lot, but it is not our asset: it has no cost, posts no
 * journal entry, and must never be consumed by our own production or sales.
 *
 * No db or network imports: safe in the browser, provable in unit tests.
 */

import { roundQty, QTY_EPSILON } from "@/lib/inventory/round";

export type OwnedLike = { ownerPartyId?: string | null };

/** True for a lot a customer owns. */
export function isClientOwned(lot: OwnedLike): boolean {
  return !!lot.ownerPartyId;
}

/**
 * The lots an operation may draw from.
 *  - no owner named: OWN stock only. Every ordinary path (sales, shipments, builds, job work, counts)
 *    calls this way, so a customer's goods can never be sold or consumed by mistake.
 *  - owner named: only THAT customer's lots. Only owner-aware paths name one.
 */
export function lotsForIssue<T extends OwnedLike>(lots: readonly T[], forOwnerId?: string | null): T[] {
  if (forOwnerId) return lots.filter(l => l.ownerPartyId === forOwnerId);
  return lots.filter(l => !isClientOwned(l));
}

export type ClientReceiptLineInput = {
  itemId?: string | null;
  qty?: number | string | null;          // quantity of record, in the item's base unit
  sourceLotNo?: string | null;           // the owner's own number for the lot (optional)
  packageCount?: number | string | null;
  grossQty?: number | string | null;
  altQty?: number | string | null;
  altUom?: string | null;
  descriptor?: string | null;
  // Job card (0171): what the customer asked for on this lot. All optional.
  shade?: string | null;
  wash?: string | null;
  promisedDate?: string | null;
  rolls?: string | null;                 // roll weights (0172); when given, the quantity is their total
};

export type ClientReceiptInput = {
  partyId?: string | null;
  receivedDate?: string | null;
  clientRef?: string | null;
  lines?: ClientReceiptLineInput[] | null;
};

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Key for comparing the owner's lot numbers: case and spacing never make two lots different. */
export function sourceLotKey(v: string | null | undefined): string {
  return String(v ?? "").trim().replace(/\s+/g, " ").toUpperCase();
}

const isBlank = (v: unknown) => v === null || v === undefined || v === "";

/**
 * What is wrong with a receipt of customer-owned goods, in words, or null when it is fine. Validates the
 * WHOLE input before anything is written (neon-http has no transactions, so a half-written receipt cannot
 * be rolled back).
 */
export function clientReceiptError(input: ClientReceiptInput): string | null {
  if (!input.partyId) return "Choose the customer these goods belong to.";
  if (!input.receivedDate || !DATE.test(input.receivedDate)) return "A valid received date is required.";
  const lines = input.lines ?? [];
  if (!lines.length) return "Add at least one lot.";
  const seen = new Set<string>();
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    const n = `Lot ${i + 1}`;
    if (!l.itemId) return `${n}: choose the item.`;
    const qty = Number(l.qty);
    if (!(qty > 0) || !Number.isFinite(qty)) return `${n}: enter the quantity (more than zero).`;
    if (roundQty(qty) <= 0) return `${n}: the quantity is too small to record.`;
    const lotNo = sourceLotKey(l.sourceLotNo);
    if (lotNo.length > 64) return `${n}: the customer lot number is longer than 64 characters.`;
    // One customer lot may arrive in two shades, so the shade is part of what makes a line a repeat.
    const dupKey = `${l.itemId}|${lotNo}|${String(l.shade ?? "").trim().toLowerCase()}`;
    if (lotNo && seen.has(dupKey)) return `${n}: the customer lot ${l.sourceLotNo!.trim()} is listed twice for the same item. Enter it once, with its total quantity.`;
    seen.add(dupKey);
    if (!isBlank(l.packageCount)) {
      const r = Number(l.packageCount);
      if (!Number.isInteger(r) || r < 0) return `${n}: the package count must be a whole number (or left blank).`;
    }
    for (const [label, v] of [["gross quantity", l.grossQty], ["second measure", l.altQty]] as const) {
      if (isBlank(v)) continue;
      const x = Number(v);
      if (!Number.isFinite(x) || x < 0) return `${n}: ${label} must be zero or more (or left blank).`;
    }
    if (!isBlank(l.altQty) && String(l.altUom ?? "").trim() === "") return `${n}: name the unit of the second measure (for example m).`;
    if (!isBlank(l.grossQty) && Number(l.grossQty) + 1e-9 < qty) {
      return `${n}: gross quantity cannot be less than the quantity.`;
    }
  }
  return null;
}

// ---------------------------------------------------------------------------------------------------------
// Re-lotting: move stock from one lot into one or more other lots, keeping value and the link.
// ---------------------------------------------------------------------------------------------------------

export type RelotSource = { lotId: string; remaining: number; allocated?: number; ownerPartyId?: string | null };
export type RelotTarget = { qty: number | string; lotNo?: string | null };
export type RelotInput = { date?: string | null; targets?: RelotTarget[] | null };

/**
 * What is wrong with turning `source` into the target lots, or null when it is fine. Rules:
 *  - the quantities moved must be more than zero and total no more than what the source lot can give up
 *    (what is left after allocations to manufacturing orders: reserved stock is spoken for);
 *  - moving the whole lot is allowed (the source is then depleted); a remainder simply stays on the source;
 *  - an owner never changes: a customer's lot can only become that customer's lots, which is automatic
 *    because the new lots copy the source's owner.
 */
export function relotError(source: RelotSource, input: RelotInput): string | null {
  if (!input.date || !DATE.test(input.date)) return "A valid date is required.";
  const targets = input.targets ?? [];
  if (!targets.length) return "Say how much goes into each new lot.";
  let total = 0;
  const wanted = new Set<string>();
  for (let i = 0; i < targets.length; i++) {
    const q = Number(targets[i].qty);
    if (!(q > 0) || !Number.isFinite(q) || roundQty(q) <= 0) return `New lot ${i + 1}: enter a quantity more than zero.`;
    total = roundQty(total + q);
    const no = sourceLotKey(targets[i].lotNo);
    if (no) {
      if (wanted.has(no)) return `New lot ${i + 1}: the lot number ${targets[i].lotNo!.trim()} is used twice. Each internal lot needs its own number.`;
      wanted.add(no);
    }
  }
  const available = roundQty(Number(source.remaining) - Number(source.allocated ?? 0));
  if (available <= QTY_EPSILON) return "That lot has nothing free to move (it is empty or fully allocated).";
  if (total > available + QTY_EPSILON) return `Only ${available} is free in that lot (${roundQty(Number(source.allocated ?? 0))} is allocated to orders); you asked to move ${total}.`;
  return null;
}
