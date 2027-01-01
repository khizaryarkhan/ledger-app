/**
 * Service rates: the pure rules. Client-safe, no db, no ledger. Industry-neutral (the charge for work done on goods a customer owns).
 *
 *  - A rate rule names a SERVICE item to bill, a rate per unit, a basis (quantity delivered, or quantity received) and optionally a
 *    minimum charge; it may be for one customer and/or one kind of goods, or for every customer / any goods.
 *  - The most specific rule wins: this customer + these goods, then this customer, then these goods for anyone, then the default.
 *  - A rule may also be for one kind of WORK: a dye method, a colour, a depth. That decides between rules for the same customer and goods.
 *  - Returned goods reworked at our cost are left off (noCharge); which goods those are is decided in billable.ts.
 *  - A delivery line is billed whole, once: the amount of each invoice line is shared back to the delivery lines it covers in
 *    proportion to the quantity billed, and the shares add up to the line exactly.
 */

import { roundQty } from "@/lib/inventory/round";
import { PROCESSES } from "@/lib/dyeing/receiving";
import { COLOURS, DEPTHS, depthFits } from "@/lib/dyeing/shades";

export const RATE_BASES = { qty_out: "Quantity delivered", qty_in: "Quantity received" } as const;
export type RateBasis = keyof typeof RATE_BASES;
export const isRateBasis = (v: unknown): v is RateBasis => typeof v === "string" && v in RATE_BASES;

/** The kind of work a rule is for; null = any. */
export type WorkScope = { colour: string | null; depth: string | null; process: string | null };
/** The work done on delivered goods. Null when not on record: a rule that asks for it then does not apply. */
export type WorkFacts = { colour: string | null; depth: string | null; processes: string[] | null };
export type RateRule = Partial<WorkScope> & { id: string; partyId: string | null; goodsItemId: string | null; serviceItemId: string; basis: RateBasis; rate: number; minCharge: number | null };

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

/** "dark navy, Reactive": the work in words, or "" when a rule is for any work. */
export const workLabel = (w: { colour?: string | null; depth?: string | null; process?: string | null }) =>
  [[w.depth, w.colour].filter(Boolean).join(" "), w.process].filter(Boolean).join(", ");

/**
 * The most specific active rule for these goods, customer and work, or null. Customer counts most, then goods, dye method, colour and
 * depth. A price for dark also covers extra dark, until extra dark has its own. A blend dyed by two methods can meet two rules equally
 * well: the dearer one applies.
 */
export function pickRule(rules: RateRule[], partyId: string | null, goodsItemId: string | null, work?: WorkFacts | null): RateRule | null {
  let best: { rule: RateRule; score: number } | null = null;
  for (const r of rules) {
    if (r.partyId && r.partyId !== partyId) continue;
    if (r.goodsItemId && r.goodsItemId !== goodsItemId) continue;
    if (r.process && !work?.processes?.includes(r.process)) continue;
    if (r.colour && r.colour !== work?.colour) continue;
    if (r.depth && !depthFits(r.depth, work?.depth)) continue;
    const score = (r.partyId ? 16 : 0) + (r.goodsItemId ? 8 : 0) + (r.process ? 4 : 0) + (r.colour ? 2 : 0) + (r.depth ? (r.depth === work?.depth ? 1 : 0.5) : 0);
    if (!best || score > best.score || (score === best.score && r.rate > best.rule.rate)) best = { rule: r, score };
  }
  return best?.rule ?? null;
}

export type DeliveryLineFacts = {
  lineId: string; deliveryId: string; deliveryNo: string | null; goodsItemId: string | null; goodsName: string;
  /** Quantity handed back, and the quantity of the customer's lot it frees (what they sent, including their share of loss). */
  qtyOut: number; released: number; noCharge: boolean; work?: WorkFacts | null;
};

/** The quantity a line is billed on, by the rule's basis. */
export const billingQty = (basis: RateBasis, l: Pick<DeliveryLineFacts, "qtyOut" | "released">) => roundQty(basis === "qty_in" ? l.released : l.qtyOut);

export type Allocation = { lineId: string; deliveryId: string; qty: number; amount: number };
export type PlannedLine = {
  ruleId: string; serviceItemId: string; work: string; basis: RateBasis; qty: number; rate: number; amount: number; minApplied: boolean; allocations: Allocation[];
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
    const rule = pickRule(rules, partyId, l.goodsItemId, l.work);
    if (!rule) {
      const kind = l.work ? workLabel({ ...l.work, process: l.work.processes?.join(" and ") }) : "";
      const name = kind ? `${l.goodsName} (${kind})` : l.goodsName;
      unpricedBy.set(name, [...(unpricedBy.get(name) ?? []), l.lineId]);
      continue;
    }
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
    out.push({ ruleId: rule.id, serviceItemId: rule.serviceItemId, work: workLabel(rule), basis: rule.basis, qty, rate: rule.rate, amount, minApplied, allocations });
  }
  return { lines: out, unpriced: [...unpricedBy.entries()].map(([goodsName, lineIds]) => ({ goodsName, lineIds })), skipped };
}

const listed = (list: readonly string[], v: unknown) => v === null || v === undefined || v === "" || list.includes(String(v));
/** Why the kind of work on a rule cannot be saved, or null. */
export function workError(w: { colour?: unknown; depth?: unknown; process?: unknown }): string | null {
  if (!listed(COLOURS, w.colour)) return "Choose the colour from the list.";
  if (!listed(DEPTHS, w.depth)) return "Choose the depth from the list.";
  if (!listed(PROCESSES, w.process)) return "Choose the dye method from the list.";
  return null;
}

/** Why a rule cannot be saved, or null. */
export function rateError(r: { rate: unknown; minCharge: unknown; basis: unknown }): string | null {
  if (!isRateBasis(r.basis)) return "Choose what the rate is charged on.";
  if (!(typeof r.rate === "number" && Number.isFinite(r.rate) && r.rate > 0 && r.rate <= 1e9)) return "Enter a rate above zero.";
  if (r.minCharge != null && !(typeof r.minCharge === "number" && Number.isFinite(r.minCharge) && r.minCharge >= 0 && r.minCharge <= 1e12)) return "A minimum charge is zero or more.";
  return null;
}
