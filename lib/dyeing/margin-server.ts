/**
 * Margin per customer: the database half (rules are pure, in margin.ts). READ-ONLY: it writes nothing and posts nothing.
 *
 * Jobs whose first batch finished in the period, for goods a customer owns, with every re-run of them whenever it finished: revenue sits on the
 * batch the goods went out of, so splitting a job over two periods would put its cost in one and its revenue in the other. Rework of returned
 * goods counts when it finished. For each: its recorded cost (ingredients and cost to run), the net amount invoiced
 * on its delivery lines (the links an invoice leaves on them) and how much of its output that covers. A batch and its re-runs are one job and share its billing.
 * Credits issued for process loss in the period reduce the customer's revenue. Amounts are net of tax and in the books' own currency.
 */

import { db } from "@/db";
import { and, eq, inArray, or, sql } from "drizzle-orm";
import { customerDeliveries, customerDeliveryLines, lossClaims, parties, processBatches, transactionLinks } from "@/db/schema";
import { LedgerValidationError } from "@/lib/ledger";
import { DELIVERY_INVOICE_RELATION } from "@/lib/dyeing/delivery-server";
import { LOSS_CLAIM_CREDIT_RELATION } from "@/lib/dyeing/claims-server";
import { jobOutput, summariseMargin, totalMargin, type MarginLoad } from "@/lib/dyeing/margin";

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

  // First batches, and rework of returned goods, finished in the period.
  const loads = await db.select({
    id: processBatches.id, customerId: processBatches.ownerPartyId, rerunOfId: processBatches.rerunOfId, reworkLineId: processBatches.reworkLineId,
    out: processBatches.actualOutQty, ingredientCost: processBatches.ingredientCost, serviceCost: processBatches.serviceCost,
  }).from(processBatches).where(and(
    eq(processBatches.orgId, orgId), eq(processBatches.status, "Done"), sql`${processBatches.ownerPartyId} is not null`, sql`${processBatches.actualOutQty} is not null`,
    sql`(${processBatches.rerunOfId} is null or ${processBatches.reworkLineId} is not null)`,
    sql`${processBatches.endedAt} >= ${f}::date and ${processBatches.endedAt} < (${t}::date + 1)`,
  )).limit(MAX_LOADS + 1);
  const truncated = loads.length > MAX_LOADS;
  const used = truncated ? loads.slice(0, MAX_LOADS) : loads;

  // Every batch of the jobs involved: up to the first batch and down to every re-run, whenever each finished.
  type Member = { id: string; rerunOfId: string | null; reworkLineId: string | null; status: string; took: number; out: number | null; customerId: string | null; ingredientCost: unknown; serviceCost: unknown };
  const cols = { id: processBatches.id, rerunOfId: processBatches.rerunOfId, reworkLineId: processBatches.reworkLineId, status: processBatches.status, took: processBatches.plannedQty, out: processBatches.actualOutQty,
    customerId: processBatches.ownerPartyId, ingredientCost: processBatches.ingredientCost, serviceCost: processBatches.serviceCost };
  const known = new Map<string, Member>();
  const looked = new Set<string>();
  let frontier = used.map(l => l.id);
  while (frontier.length) {
    frontier.forEach(id => looked.add(id));
    const rows = await db.select(cols).from(processBatches)
      .where(and(eq(processBatches.orgId, orgId), or(inArray(processBatches.id, frontier), inArray(processBatches.rerunOfId, frontier))));
    for (const r of rows) known.set(r.id, { ...r, took: num(r.took), out: r.status === "Done" && r.out != null ? num(r.out) : null });
    frontier = [...new Set(rows.flatMap(r => [r.id, r.rerunOfId]).filter((x): x is string => !!x && !looked.has(x)))];
  }
  const rootOf = (id: string): string => { let cur = id; for (let r = known.get(cur)?.rerunOfId; r && known.has(r); r = known.get(cur)?.rerunOfId) cur = r; return cur; };
  const jobs = new Map<string, Member[]>();
  for (const m of known.values()) { const root = rootOf(m.id); jobs.set(root, [...(jobs.get(root) ?? []), m]); }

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

  const first = new Set(used.filter(l => !l.reworkLineId).map(l => l.id));
  const reruns = [...known.values()].filter(m => m.rerunOfId && !m.reworkLineId && m.out != null && first.has(rootOf(m.id)));
  const facts: MarginLoad[] = [...used, ...reruns].map(l => {
    const root = known.get(rootOf(l.id))!;
    const own = billed.get(l.id);
    // Returned goods were counted as output the first time, so only the job's own batches make up its output and its billing.
    const members = jobs.get(root.id)!.filter(m => !m.reworkLineId && m.status !== "Cancelled");
    return {
      loadId: l.id, customerId: l.customerId!, outQty: num(l.out),
      ingredientCost: l.ingredientCost == null ? null : num(l.ingredientCost), serviceCost: l.serviceCost == null ? null : num(l.serviceCost),
      revenue: own?.revenue ?? 0,
      // Rework of goods that predate the app has no first batch and was billed before it, so its cost counts as spent.
      ...(root.reworkLineId ? { rootOutQty: 1, rootInvoicedOut: 1 } : {
        rootOutQty: jobOutput(root.out ?? 0, members.filter(m => m.id !== root.id)),
        rootInvoicedOut: members.reduce((t, m) => t + (billed.get(m.id)?.out ?? 0), 0),
      }),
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
