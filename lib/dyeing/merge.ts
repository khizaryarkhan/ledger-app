/**
 * Merging lots — the pure rules (many lots become ONE lot).
 *
 * The mirror of re-lotting: a re-lot turns one lot into several, a merge turns several into one. Useful to
 * a co-packer blending supplier lots, a processor consolidating small customer lots into one internal lot,
 * or any manufacturer that wants a single internal number for stock that arrived in pieces.
 *
 * Decided rules (the owner's call):
 *  - cost is the WEIGHTED AVERAGE of what is taken (value is conserved: nothing posts to the ledger);
 *  - expiry (and best-before, production date) is the EARLIEST of the sources: the merged lot is only as
 *    good as its shortest-lived part;
 *  - received date is the EARLIEST source, so the lot keeps the age of its oldest part and FIFO is never
 *    flattered by merging;
 *  - one item and one owner only: own and customer stock never mix, and neither do two customers' goods;
 *  - a descriptor, supplier or batch is kept only when every source agrees; otherwise it is left blank and
 *    the lineage (lot_relots) still says exactly where every part came from.
 *
 * No db or network imports: safe in the browser, provable in unit tests.
 */

import { roundQty, QTY_EPSILON } from "@/lib/inventory/round";

const DATE = /^\d{4}-\d{2}-\d{2}$/;

export interface MergeLot {
  lotId: string;
  itemId: string;
  /** Quantity left in the lot and the part of it already spoken for (orders, machine loads). */
  remaining: number;
  allocated?: number;
  unitCost: number;
  ownerPartyId?: string | null;
  status?: string | null;
  receivedDate?: string | null;
  expiryDate?: string | null;
  bestBeforeDate?: string | null;
  productionDate?: string | null;
  supplierId?: string | null;
  supplierSkuId?: string | null;
  skuId?: string | null;
  supplierBatchNo?: string | null;
  sourceLotNo?: string | null;
  descriptor?: string | null;
  altUom?: string | null;
  /** How much to take from this lot. */
  take: number;
}

export interface MergeInput { date?: string | null; lotNo?: string | null }

const day = (v: unknown): string | null => {
  if (v === null || v === undefined || v === "") return null;
  const s = String(v).slice(0, 10);
  return DATE.test(s) ? s : null;
};

/** The earliest of the dates given (YYYY-MM-DD compared as text); null when none is set. */
export function earliestDay(values: unknown[]): string | null {
  let best: string | null = null;
  for (const v of values) { const d = day(v); if (d && (best === null || d < best)) best = d; }
  return best;
}

/** The value every source shares, or null when they differ or any is blank. */
function sharedValue<T>(values: (T | null | undefined)[]): T | null {
  if (!values.length) return null;
  const first = values[0];
  if (first === null || first === undefined || (first as unknown) === "") return null;
  return values.every(v => v === first) ? first : null;
}

/** What is wrong with this merge, in words, or null when it is fine. Validates everything before any write. */
export function mergeError(lots: readonly MergeLot[], input: MergeInput): string | null {
  if (!input.date || !DATE.test(input.date)) return "A valid date is required.";
  if (lots.length < 2) return "Choose at least two lots to merge. (To change a single lot, re-lot it instead.)";
  const ids = new Set<string>();
  for (const l of lots) {
    if (ids.has(l.lotId)) return "A lot is listed twice. List each lot once, with the quantity to take from it.";
    ids.add(l.lotId);
  }
  const item = lots[0].itemId;
  if (lots.some(l => l.itemId !== item)) return "These lots are different items. Only lots of the same item can be merged.";
  const owner = lots[0].ownerPartyId ?? null;
  if (lots.some(l => (l.ownerPartyId ?? null) !== owner)) {
    return "These lots have different owners. Our own stock and each customer's goods stay separate, so they cannot be merged.";
  }
  for (let i = 0; i < lots.length; i++) {
    const l = lots[i];
    if (l.status && l.status !== "Open") return `Lot ${i + 1} is empty.`;
    const q = Number(l.take);
    if (!(q > 0) || !Number.isFinite(q) || roundQty(q) <= 0) return `Lot ${i + 1}: enter a quantity to take, more than zero.`;
    const free = roundQty(Number(l.remaining) - Number(l.allocated ?? 0));
    if (q > free + QTY_EPSILON) {
      return `Lot ${i + 1}: only ${free} is free (${roundQty(Number(l.allocated ?? 0))} is held by orders or machine batches); you asked for ${roundQty(q)}.`;
    }
  }
  if (input.lotNo && input.lotNo.trim().length > 64) return "The lot number is longer than 64 characters.";
  return null;
}

export interface MergeResult {
  qty: number;
  /** Weighted-average cost per unit, to 6dp. 0 for customer-owned goods. */
  unitCost: number;
  /** Total value taken from the sources (what leaves them). */
  value: number;
  receivedDate: string | null;
  expiryDate: string | null;
  bestBeforeDate: string | null;
  productionDate: string | null;
  supplierId: string | null;
  supplierSkuId: string | null;
  skuId: string | null;
  supplierBatchNo: string | null;
  sourceLotNo: string | null;
  descriptor: string | null;
  altUom: string | null;
}

/** What the merged lot looks like. Call only after mergeError returned null. */
export function mergeResult(lots: readonly MergeLot[]): MergeResult {
  const qty = roundQty(lots.reduce((s, l) => s + Number(l.take), 0));
  const value = lots.reduce((s, l) => s + Number(l.take) * Number(l.unitCost || 0), 0);
  const unitCost = qty > 0 ? Math.round((value / qty) * 1e6) / 1e6 : 0;
  return {
    qty, unitCost, value: Math.round(value * 1e4) / 1e4,
    receivedDate: earliestDay(lots.map(l => l.receivedDate)),
    expiryDate: earliestDay(lots.map(l => l.expiryDate)),
    bestBeforeDate: earliestDay(lots.map(l => l.bestBeforeDate)),
    productionDate: earliestDay(lots.map(l => l.productionDate)),
    supplierId: sharedValue(lots.map(l => l.supplierId)),
    supplierSkuId: sharedValue(lots.map(l => l.supplierSkuId)),
    skuId: sharedValue(lots.map(l => l.skuId)),
    supplierBatchNo: sharedValue(lots.map(l => l.supplierBatchNo)),
    sourceLotNo: sharedValue(lots.map(l => l.sourceLotNo)),
    descriptor: sharedValue(lots.map(l => l.descriptor)),
    altUom: sharedValue(lots.map(l => l.altUom)),
  };
}
