/**
 * How much of an order line has been billed (pure).
 *
 * There are two ways to bill one: straight from the order, which adds to the line's invoiced AMOUNT, and from
 * a goods receipt or shipment, which adds to its billed QUANTITY. Reading only the amount left an order that
 * was received, billed and paid showing "0% billed" with a live "Bill remaining" button.
 */

export type BilledLine = { amount: unknown; invoicedAmount: unknown; billedQty: unknown; orderedBaseQty: unknown };

const n = (v: unknown) => Number(v ?? 0) || 0;
const cents = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100;

/** The part of the line's net amount already billed, by either route; never more than the line. */
export function billedNet(l: BilledLine): number {
  const amount = n(l.amount), ordered = n(l.orderedBaseQty);
  const byQty = ordered > 0 ? cents(amount * Math.min(1, n(l.billedQty) / ordered)) : 0;
  return Math.max(n(l.invoicedAmount), byQty);
}

/** Open, Partial or Closed, from what has been billed. An order already closed stays closed. */
export function billedStatus(stored: string, net: number, billed: number): string {
  if (stored === "Closed" || (net > 0 && billed >= net - 0.005)) return "Closed";
  return billed > 0.005 ? "Partial" : stored;
}
