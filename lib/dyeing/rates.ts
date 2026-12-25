/**
 * Service rates: the pure rules. Client-safe, no db, no ledger. Industry-neutral (the charge for work done on goods a customer owns).
 *
 *  - A rate rule names a SERVICE item to bill, a rate per unit, a basis (quantity delivered, or quantity received) and optionally a
 *    minimum charge; it may be for one customer and/or one kind of goods, or for every customer / any goods.
 *  - The most specific rule wins: this customer + these goods, then this customer, then these goods for anyone, then the default.
 *  - Returned goods reworked at our cost are left off (noCharge); which goods those are is decided in billable.ts.
 *  - A delivery line is billed whole, once: the amount of each invoice line is shared back to the delivery lines it covers in
 *    proportion to the quantity billed, and the shares add up to the line exactly.
 */

import { roundQty } from "@/lib/inventory/round";

export const RATE_BASES = { qty_out: "Quantity delivered", qty_in: "Quantity received" } as const;
export type RateBasis = keyof typeof RATE_BASES;
export const isRateBasis = (v: unknown): v is RateBasis => typeof v === "string" && v in RATE_BASES;

export type RateRule = { id: string; partyId: string | null; goodsItemId: string | null; serviceItemId: string; basis: RateBasis; rate: number; minCharge: number | null };

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

/** The most specific active rule for these goods and customer, or null. */
export function pickRule(rules: RateRule[], partyId: string | null, goodsItemId: string | null): RateRule | null {
  let best: { rule: RateRule; score: number } | null = null;
  for (const r of rules) {
    if (r.partyId && r.partyId !== partyId) continue;
    if (r.goodsItemId && r.goodsItemId !== goodsItemId) continue;
    const score = (r.partyId ? 2 : 0) + (r.goodsItemId ? 1 : 0);
    if (!best || score > best.score) best = { rule: r, score };
  }
  return best?.rule ?? null;
}

export type DeliveryLineFacts = {
  lineId: string; deliveryId: string; deliveryNo: string | null; goodsItemId: string | null; goodsName: string;
  /** Quantity handed back, and the quantity of the customer's lot it frees (what they sent, including their share of loss). */
  qtyOut: number; released: number; noCharge: boolean;
};

/** The quantity a line is billed on, by the rule's basis. */
export const billingQty = (basis: RateBasis, l: Pick<DeliveryLineFacts, "qtyOut" | "released">) => roundQty(basis === "qty_in" ? l.released : l.qtyOut);

export type Allocation = { lineId: string; deliveryId: string; qty: number; amount: number };
export type PlannedLine = {
  ruleId: string; serviceItemId: string; basis: RateBasis; qty: number; rate: number; amount: number; minApplied: boolean; allocations: Allocation[];
};
export type Plan = {
  lines: PlannedLine[];
  /** Goods with no rate rule: the invoice cannot be made until one is set. */
  unpriced: { goodsName: string; lineIds: string[] }[];
  /** Lines left off on purpose (returned goods, reworked at our cost). */
  skipped: { lineId: string; reason: "noCharge" }[];
};

/**
 * Turn delivery lines into the invoice lines they are billed as. One invoice line per rule. A minimum charge replaces a smaller
 * amount (the line then reads as one minimum charge). Amounts are in 2 decimals and the shares per delivery line add up exactly.
 */
export function planServiceLines(lines: DeliveryLineFacts[], rules: RateRule[], partyId: string | null): Plan {
  const skipped: Plan["skipped"] = [];
  const unpricedBy = new Map<string, string[]>();
  const groups = new Map<string, { rule: RateRule; items: { l: DeliveryLineFacts; qty: number }[] }>();
  for (const l of lines) {
    if (l.noCharge) { skipped.push({ lineId: l.lineId, reason: "noCharge" }); continue; }
    const rule = pickRule(rules, partyId, l.goodsItemId);
    if (!rule) { unpricedBy.set(l.goodsName, [...(unpricedBy.get(l.goodsName) ?? []), l.lineId]); continue; }
    const g = groups.get(rule.id) ?? { rule, items: [] };
    g.items.push({ l, qty: billingQty(rule.basis, l) });
    groups.set(rule.id, g);
  }
  const out: PlannedLine[] = [];
  for (const { rule, items } of groups.values()) {
    const qty = roundQty(items.reduce((s, x) => s + x.qty, 0));
    const raw = round2(qty * rule.rate);
    const minApplied = rule.minCharge != null && raw < rule.minCharge;
    const amount = minApplied ? round2(rule.minCharge!) : raw;
    let left = amount;
    const allocations = items.map((x, i) => {
      const last = i === items.length - 1;
      const a = last ? left : qty > 0 ? round2((amount * x.qty) / qty) : 0;
      left = round2(left - a);
      return { lineId: x.l.lineId, deliveryId: x.l.deliveryId, qty: x.qty, amount: a };
    });
    out.push({ ruleId: rule.id, serviceItemId: rule.serviceItemId, basis: rule.basis, qty, rate: rule.rate, amount, minApplied, allocations });
  }
  return { lines: out, unpriced: [...unpricedBy.entries()].map(([goodsName, lineIds]) => ({ goodsName, lineIds })), skipped };
}

/** Why a rule cannot be saved, or null. */
export function rateError(r: { rate: unknown; minCharge: unknown; basis: unknown }): string | null {
  if (!isRateBasis(r.basis)) return "Choose what the rate is charged on.";
  if (!(typeof r.rate === "number" && Number.isFinite(r.rate) && r.rate > 0 && r.rate <= 1e9)) return "Enter a rate above zero.";
  if (r.minCharge != null && !(typeof r.minCharge === "number" && Number.isFinite(r.minCharge) && r.minCharge >= 0 && r.minCharge <= 1e12)) return "A minimum charge is zero or more.";
  return null;
}
