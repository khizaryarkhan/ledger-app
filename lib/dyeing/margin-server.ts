/**
 * Margin per customer: the database half (rules are pure, in margin.ts). READ-ONLY: it writes nothing and posts nothing.
 *
 * Loads finished in the period, for goods a customer owns. For each: its recorded cost (ingredients and cost to run), the net amount invoiced
 * on its delivery lines (the links an invoice leaves on them) and how much of its output that covers. A re-run follows its original's billing.
 * Credits issued for process loss in the period reduce the customer's revenue. Amounts are net of tax and in the books' own currency.
 */

import { db } from "@/db";
import { and, eq, inArray, sql } from "drizzle-orm";
import { customerDeliveries, customerDeliveryLines, lossClaims, parties, processBatches, transactionLinks } from "@/db/schema";
import { LedgerValidationError } from "@/lib/ledger";
import { DELIVERY_INVOICE_RELATION } from "@/lib/dyeing/delivery-server";
import { LOSS_CLAIM_CREDIT_RELATION } from "@/lib/dyeing/claims-server";
import { summariseMargin, totalMargin, type MarginLoad } from "@/lib/dyeing/margin";

const num = (v: unknown) => Number(v ?? 0);
const MAX_LOADS = 5000;
const dayRe = /^(\d{4})-(\d{2})-(\d{2})$/;
function validDay(v: unknown): v is string {
  const m = typeof v === "string" ? dayRe.exec(v) : null;
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dim = [31, y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][mo - 1];
  return mo >= 1 && mo <= 12 && d >= 1 && d <= dim;
}

export async function marginReport(orgId: string, from: unknown, to: unknown) {
  if (!validDay(from) || !validDay(to)) throw new LedgerValidationError("Give both dates as real days (YYYY-MM-DD).");
  if (from > to) throw new LedgerValidationError("The end date must not be before the start date.");
  const f = String(from), t = String(to);

  // The loads finished in the period, for a customer's goods.
  const loads = await db.select({
    id: processBatches.id, customerId: processBatches.ownerPartyId, rerunOfId: processBatches.rerunOfId, reworkLineId: processBatches.reworkLineId,
    out: processBatches.actualOutQty, ingredientCost: processBatches.ingredientCost, serviceCost: processBatches.serviceCost,
  }).from(processBatches).where(and(
    eq(processBatches.orgId, orgId), eq(processBatches.status, "Done"), sql`${processBatches.ownerPartyId} is not null`, sql`${processBatches.actualOutQty} is not null`,
    sql`${processBatches.endedAt} >= ${f}::date and ${processBatches.endedAt} < (${t}::date + 1)`,
  )).limit(MAX_LOADS + 1);
  const truncated = loads.length > MAX_LOADS;
  const used = truncated ? loads.slice(0, MAX_LOADS) : loads;

  // Each load's root (a re-run follows its original, however far back), fetched when the original finished before the period.
  const known = new Map<string, { id: string; rerunOfId: string | null; reworkLineId: string | null; out: number }>(used.map(l => [l.id, { id: l.id, rerunOfId: l.rerunOfId, reworkLineId: l.reworkLineId, out: num(l.out) }]));
  for (let depth = 0; depth < 5; depth++) {
    const need = [...new Set([...known.values()].map(k => k.rerunOfId).filter((x): x is string => !!x && !known.has(x)))];
    if (!need.length) break;
    const more = await db.select({ id: processBatches.id, rerunOfId: processBatches.rerunOfId, reworkLineId: processBatches.reworkLineId, out: processBatches.actualOutQty }).from(processBatches)
      .where(and(eq(processBatches.orgId, orgId), inArray(processBatches.id, need)));
    for (const m of more) known.set(m.id, { id: m.id, rerunOfId: m.rerunOfId, reworkLineId: m.reworkLineId, out: num(m.out) });
    if (!more.length) break;
  }
  const rootOf = (id: string): string => { let cur = id; for (let i = 0; i < 6; i++) { const r = known.get(cur)?.rerunOfId; if (!r || !known.has(r)) break; cur = r; } return cur; };

  // What has been invoiced on the delivery lines of every load involved: the net amount, and the output it covers.
  const batchIds = [...known.keys()];
  const billed = new Map<string, { revenue: number; out: number }>();
  if (batchIds.length) {
    const lines = await db.select({ id: customerDeliveryLines.id, batchId: customerDeliveryLines.batchId, qtyOut: customerDeliveryLines.qtyOut })
      .from(customerDeliveryLines).innerJoin(customerDeliveries, eq(customerDeliveries.id, customerDeliveryLines.deliveryId))
      .where(and(eq(customerDeliveryLines.orgId, orgId), inArray(customerDeliveryLines.batchId, batchIds), eq(customerDeliveries.status, "Posted")));
    const links = lines.length ? await db.select({ lineId: transactionLinks.fromLineId, amount: transactionLinks.amount }).from(transactionLinks)
      .where(and(eq(transactionLinks.orgId, orgId), eq(transactionLinks.relation, DELIVERY_INVOICE_RELATION), eq(transactionLinks.fromType, "CustomerDelivery"), inArray(transactionLinks.fromLineId, lines.map(l => l.id)))) : [];
    const amountByLine = new Map<string, number>();
    for (const k of links) if (k.lineId) amountByLine.set(k.lineId, (amountByLine.get(k.lineId) ?? 0) + num(k.amount));
    for (const l of lines) {
      if (!amountByLine.has(l.id)) continue;            // not invoiced: no revenue, and none of its output counted as billed
      const cur = billed.get(l.batchId) ?? { revenue: 0, out: 0 };
      cur.revenue += amountByLine.get(l.id)!; cur.out += num(l.qtyOut);
      billed.set(l.batchId, cur);
    }
  }

  const facts: MarginLoad[] = used.map(l => {
    const root = rootOf(l.id);
    const own = billed.get(l.id), rb = billed.get(root);
    return {
      loadId: l.id, customerId: l.customerId!, outQty: num(l.out),
      ingredientCost: l.ingredientCost == null ? null : num(l.ingredientCost), serviceCost: l.serviceCost == null ? null : num(l.serviceCost),
      revenue: own?.revenue ?? 0, rootOutQty: known.get(root)?.out ?? num(l.out),
      // Rework of goods that predate the app is its own root and is never billed, nor is a re-run of it: count its cost as spent.
      rootInvoicedOut: known.get(root)?.reworkLineId && !known.get(root)?.rerunOfId ? num(known.get(root)!.out) : rb?.out ?? 0,
      rework: !!l.reworkLineId,
    };
  });

  // Credits issued for process loss in the period (by the day the credit was made), per customer.
  const creditRows = await db.select({ partyId: lossClaims.partyId, amount: transactionLinks.amount }).from(transactionLinks)
    .innerJoin(lossClaims, eq(lossClaims.id, transactionLinks.fromId))
    .where(and(
      eq(transactionLinks.orgId, orgId), eq(transactionLinks.relation, LOSS_CLAIM_CREDIT_RELATION), eq(transactionLinks.fromType, "LossClaim"),
      sql`${transactionLinks.createdAt} >= ${f}::date and ${transactionLinks.createdAt} < (${t}::date + 1)`,
    ));
  const credits = new Map<string, number>();
  for (const c of creditRows) credits.set(c.partyId, (credits.get(c.partyId) ?? 0) + num(c.amount));

  const rows = summariseMargin(facts, credits);
  const names = rows.length ? await db.select({ id: parties.id, name: parties.name }).from(parties).where(and(eq(parties.orgId, orgId), inArray(parties.id, rows.map(r => r.customerId)))) : [];
  const nameOf = new Map(names.map(n => [n.id, n.name]));
  return {
    from: f, to: t, truncated, limit: MAX_LOADS,
    rows: rows.map(r => ({ ...r, customerName: nameOf.get(r.customerId) ?? "Customer" })),
    total: totalMargin(rows),
  };
}
