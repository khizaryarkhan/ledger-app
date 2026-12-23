/**
 * Customer deliveries: the pure rules. Client-safe, no db. Industry-neutral (goods a customer owns, handed back after processing).
 *
 * Quantity and lot number only: a delivery posts no ledger entry, no cost and no stock value. It frees quantity on the customer's
 * LOT: what went out plus the lot's share of the process loss, so a lot delivered in full is emptied and a part-delivered lot keeps
 * exactly the goods still to come.
 *
 * What may be delivered is worked out per (finished load, source lot) "share":
 *   out share of the load for that lot  -  what re-runs have taken from it  -  what earlier deliveries took,
 * and only while the load is finished and its quality is not Hold or Failed.
 */

import { roundQty } from "@/lib/inventory/round";
import type { QualityStatus } from "@/lib/dyeing/loss";

export type ShareFacts = {
  /** Whether the load is finished (status Done). */
  finished: boolean; quality: QualityStatus;
  /** The load's quantity out apportioned to this lot. */
  outShare: number;
  /** Taken from this share by live re-runs (planned, running or done): those goods are in the machine again. */
  rerunTaken: number;
  /** Already delivered from this share (posted deliveries only). */
  delivered: number;
  /** The exporter requires a passed testing report and this batch has none. */
  reportMissing?: boolean;
};
export type Blocked = null | "unfinished" | "hold" | "failed" | "report";
export type ShareAvailability = { remaining: number; available: number; blocked: Blocked };

/** How much of one share may be delivered now, and why not when it may not. `remaining` is what is left even if blocked. */
export function shareAvailability(f: ShareFacts): ShareAvailability {
  const remaining = Math.max(0, roundQty(f.outShare - f.rerunTaken - f.delivered));
  const blocked: Blocked = !f.finished ? "unfinished" : f.quality === "Hold" ? "hold" : f.quality === "Failed" ? "failed" : f.reportMissing ? "report" : null;
  return { remaining, available: blocked ? 0 : remaining, blocked };
}

export const BLOCKED_TEXT: Record<Exclude<Blocked, null>, string> = {
  unfinished: "not finished yet", hold: "on hold", failed: "failed a check", report: "waiting for its testing report",
};

/**
 * The quantity each delivery line frees on its LOT. `qtys` are the lines of ONE lot in this delivery.
 *  - The lot's yield is loaded / final (final = loaded - loss over every finished load), so delivering `q` frees q x loaded / final.
 *  - When this delivery brings the lot's total delivered up to everything that came out, it frees whatever is left of what was
 *    loaded, so rounding can never leave a sliver behind and the lot is emptied exactly.
 *  - The last line takes the rounding remainder, so the parts add back to the total.
 */
export function releaseFor(qtys: number[], lot: { loadedQty: number; finalQty: number; deliveredBefore: number; releasedBefore: number }): number[] {
  const q = roundQty(qtys.reduce((s, x) => s + x, 0));
  if (!qtys.length || q <= 0) return qtys.map(() => 0);
  if (!(lot.finalQty > 0) || !(lot.loadedQty > 0)) return qtys.map(x => roundQty(x));
  const completes = lot.deliveredBefore + q >= lot.finalQty - 1e-6;
  const total = completes ? Math.max(0, roundQty(lot.loadedQty - lot.releasedBefore)) : roundQty((q * lot.loadedQty) / lot.finalQty);
  let left = total;
  return qtys.map((x, i) => {
    const last = i === qtys.length - 1;
    const r = last ? left : roundQty((x * total) / q);
    left = roundQty(left - r);
    return Math.max(0, r);
  });
}

export const shareKey = (batchId: string, lotId: string) => `${batchId}|${lotId}`;

/** Why these delivery lines cannot be posted, or null. `available` is the quantity open to deliver per share. */
export function deliveryLineError(lines: { batchId: string; lotId: string; qty: number }[], available: Map<string, { available: number; blocked: Blocked; label: string }>): string | null {
  if (!lines.length) return "Choose at least one lot to deliver.";
  const seen = new Set<string>();
  for (const l of lines) {
    const k = shareKey(l.batchId, l.lotId);
    const a = available.get(k);
    if (!a) return "One of the lines is not goods of this customer that have been finished.";
    if (seen.has(k)) return `${a.label} is listed twice.`;
    seen.add(k);
    if (!(Number.isFinite(l.qty) && l.qty > 0)) return `${a.label}: enter a quantity more than zero.`;
    if (a.blocked) return `${a.label} is ${BLOCKED_TEXT[a.blocked]}, so it cannot be delivered.`;
    if (l.qty > a.available + 1e-9) return `${a.label}: only ${a.available} is left to deliver.`;
  }
  return null;
}
