/**
 * The accounting side of customer deliveries. lib/dyeing never reads the ledger (a guard in tests/customer-stock-architecture.test.ts
 * enforces it), so anything that needs an invoice's number, or posts one, lives here.
 *
 * Invoice from deliveries: bills the WORK done on a customer's goods (a service), through the ordinary Invoice engine
 * (postDocument), exactly the way invoiceFromShipments bills shipped goods, except that the lines are service items that move
 * no stock. A delivery line is billed whole and only once: it is tied to its invoice by a link, "invoiced" is derived from that
 * link (so deleting the invoice frees the delivery without touching deleteDocument), and a unique index makes a second live
 * invoice for the same delivery line impossible even if two are made at the same moment.
 */

import { db } from "@/db";
import { and, eq, inArray, sql } from "drizzle-orm";
import {
  apItems, apTaxRates, customerDeliveries, customerDeliveryLines, customers as customersTable, dyeLots, inventoryLots, journalEntries, lotReceiving, organisations, parties, processBatches, reworkLines, shades, taxCodes,
} from "@/db/schema";
import { LedgerValidationError } from "@/lib/ledger";
import { postDocument, deleteDocument, withTax } from "@/lib/accounting/documents";
import { taxPostings } from "@/lib/accounting/tax-engine";
import { createLink } from "@/lib/accounting/links";
import { itemCanBeSold, kindOf } from "@/lib/inventory/item-kinds";
import { roundQty } from "@/lib/inventory/round";
import { DELIVERY_INVOICE_RELATION, invoicedLines } from "@/lib/dyeing/delivery-server";
import { isBillable, isChargedRework } from "@/lib/dyeing/billable";
import { ordersOfLots } from "@/lib/dyeing/order-links";
import { activeRules } from "@/lib/dyeing/rates-server";
import { planServiceLines, RATE_BASES, type Allocation, type DeliveryLineFacts } from "@/lib/dyeing/rates";

const fail = (m: string): never => { throw new LedgerValidationError(m); };
const num = (v: unknown) => Number(v ?? 0);
const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuid = (v: unknown): v is string => typeof v === "string" && uuidRe.test(v);
const isDup = (e: any) => String(e?.code ?? e?.cause?.code ?? "") === "23505" || /duplicate key/i.test(String(e?.message ?? ""));
const isDay = (v: unknown): v is string => {
  const m = typeof v === "string" ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(v) : null;
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dim = [31, y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][mo - 1];
  return mo >= 1 && mo <= 12 && d >= 1 && d <= dim;
};

/**
 * Why a customer cannot be invoiced or credited from here, or null. One document, one currency: a customer whose currency is not the
 * books' own is handled from the ordinary New Invoice / New Credit Note form for now. Shared by the invoice and the loss-claim credit.
 */
export async function foreignCurrencyProblem(orgId: string, partyId: string, partyName: string): Promise<string | null> {
  const [org] = await db.select({ home: organisations.currency, multi: organisations.multicurrencyEnabled }).from(organisations).where(eq(organisations.id, orgId)).limit(1);
  const [cust] = await db.select({ ccy: customersTable.currency }).from(customersTable).where(and(eq(customersTable.id, partyId), eq(customersTable.orgId, orgId))).limit(1);
  if (org?.multi && cust?.ccy && org.home && cust.ccy.toUpperCase() !== org.home.toUpperCase()) {
    return `${partyName} is invoiced in ${cust.ccy}. Create this document from the ordinary form for now.`;
  }
  return null;
}

/** Document numbers of invoices by entry id, for showing "invoiced on INV-0042" beside a delivery. Read-only. */
export async function invoiceNumbers(orgId: string, entryIds: (string | null | undefined)[]): Promise<Map<string, string | null>> {
  const ids = [...new Set(entryIds.filter((x): x is string => !!x))];
  const out = new Map<string, string | null>();
  if (!ids.length) return out;
  const rows = await db.select({ id: journalEntries.id, doc: journalEntries.docNumber }).from(journalEntries)
    .where(and(eq(journalEntries.orgId, orgId), inArray(journalEntries.id, ids)));
  for (const r of rows) out.set(r.id, r.doc);
  return out;
}

export type InvoicePlanLine = {
  ruleId: string; serviceItemId: string; serviceName: string; uom: string | null; description: string; qty: number; rate: number; amount: number;
  minApplied: boolean; basisLabel: string; allocations: Allocation[]; taxRateId: string | null; taxCodeId: string | null;
};
export type InvoicePlan = {
  customer: { id: string; name: string };
  deliveries: { id: string; no: string | null }[];
  lines: InvoicePlanLine[];
  /** Before tax. */
  total: number;
  taxes: { label: string; amount: number }[];
  grandTotal: number;
  /** Goods with no rate rule, and lines left off on purpose. */
  unpriced: { goodsName: string }[];
  skipped: { deliveryNo: string | null; goodsName: string; reason: string }[];
  alreadyInvoiced: number;
  /** Everything that stops this being posted, in words. Empty = ready. */
  problems: string[];
  terms: { termsDays: number | null };
  /** The customer's own order number, when all the goods came against one: what their accounts department matches the invoice to. */
  customerRef: string | null;
};

/**
 * The tax on this invoice: "" = as set on each service item, "none", "rate:<id>" or "code:<id>" (the tax rates and tax codes of
 * Accounting, Setup). A choice must be one of this organisation's own and still in use.
 */
async function taxChoice(orgId: string, raw: unknown): Promise<{ taxRateId: string | null; taxCodeId: string | null } | null> {
  const v = String(raw ?? "");
  if (!v) return null;
  if (v === "none") return { taxRateId: null, taxCodeId: null };
  const [kind, id] = v.split(":");
  if (isUuid(id) && kind === "rate") {
    const [r] = await db.select({ id: apTaxRates.id }).from(apTaxRates).where(and(eq(apTaxRates.orgId, orgId), eq(apTaxRates.id, id), sql`coalesce(${apTaxRates.status}, 'Active') <> 'Inactive'`)).limit(1);
    if (r) return { taxRateId: id, taxCodeId: null };
  }
  if (isUuid(id) && kind === "code") {
    const [c] = await db.select({ id: taxCodes.id }).from(taxCodes).where(and(eq(taxCodes.orgId, orgId), eq(taxCodes.id, id))).limit(1);
    if (c) return { taxRateId: null, taxCodeId: id };
  }
  return fail("That tax was not found, or is no longer in use.");
}

/** What invoicing these deliveries would post. Read-only: the same plan is used to preview and to post, so they cannot differ. */
export async function planDeliveryInvoice(orgId: string, deliveryIds: unknown, tax: { choice?: unknown; date?: unknown } = {}): Promise<InvoicePlan> {
  if (!Array.isArray(deliveryIds) || !deliveryIds.length) fail("Choose at least one delivery to invoice.");
  const ids = [...new Set((deliveryIds as unknown[]).map(String))];
  if (ids.length > 50) fail("That is too many deliveries for one invoice.");
  if (ids.some(i => !isUuid(i))) fail("One of the deliveries is not valid.");

  const heads = await db.select().from(customerDeliveries).where(and(eq(customerDeliveries.orgId, orgId), inArray(customerDeliveries.id, ids)));
  if (heads.length !== ids.length) fail("One of the deliveries was not found.");
  const voided = heads.find(h => h.status !== "Posted");
  if (voided) fail(`${voided.deliveryNo ?? "A delivery"} is void and cannot be invoiced.`);
  const partyIds = [...new Set(heads.map(h => h.partyId))];
  if (partyIds.length > 1) fail("All selected deliveries must be for the same customer.");
  const partyId = partyIds[0];
  const [party] = await db.select({ id: parties.id, name: parties.name }).from(parties).where(and(eq(parties.id, partyId), eq(parties.orgId, orgId), eq(parties.partyType, "customer"))).limit(1);
  if (!party) return fail("That customer was not found.");
  const noOf = new Map(heads.map(h => [h.id, h.deliveryNo]));

  const rows = await db.select({
    id: customerDeliveryLines.id, lotId: customerDeliveryLines.lotId, deliveryId: customerDeliveryLines.deliveryId, qtyOut: customerDeliveryLines.qtyOut, released: customerDeliveryLines.releasedQty,
    goodsItemId: inventoryLots.itemId, goodsName: apItems.name, reworkLineId: processBatches.reworkLineId,
    fault: reworkLines.fault, charge: reworkLines.charge, colour: shades.colour, depth: shades.depth, lotProcesses: dyeLots.processes, asked: lotReceiving.processes,
  }).from(customerDeliveryLines)
    .innerJoin(inventoryLots, eq(inventoryLots.id, customerDeliveryLines.lotId)).innerJoin(apItems, eq(apItems.id, inventoryLots.itemId))
    .innerJoin(processBatches, eq(processBatches.id, customerDeliveryLines.batchId))
    .leftJoin(reworkLines, and(eq(reworkLines.id, processBatches.reworkLineId), eq(reworkLines.orgId, orgId)))
    // The work done: the shade and dye methods of the dye lot, else what this lot was received for.
    .leftJoin(dyeLots, eq(dyeLots.id, processBatches.dyeLotId))
    .leftJoin(lotReceiving, eq(lotReceiving.lotId, customerDeliveryLines.lotId))
    .leftJoin(shades, eq(shades.id, sql`coalesce(${dyeLots.shadeId}, ${lotReceiving.shadeId})`))
    .where(and(eq(customerDeliveryLines.orgId, orgId), inArray(customerDeliveryLines.deliveryId, ids)));
  const done = await invoicedLines(orgId, ids);
  const open = rows.filter(r => !done.has(r.id));
  if (!open.length) fail("These deliveries are already invoiced.");

  const charged = new Set(open.filter(isChargedRework).map(r => r.id));
  const facts: DeliveryLineFacts[] = open.map(r => ({
    lineId: r.id, deliveryId: r.deliveryId, deliveryNo: noOf.get(r.deliveryId) ?? null, goodsItemId: r.goodsItemId, goodsName: r.goodsName,
    qtyOut: num(r.qtyOut), released: num(r.released), noCharge: !isBillable(r),
    work: { colour: r.colour, depth: r.depth, processes: r.lotProcesses ?? r.asked },
  }));
  const plan = planServiceLines(facts, await activeRules(orgId), partyId);

  const problems: string[] = [];
  for (const u of plan.unpriced) problems.push(`No service rate for ${u.goodsName}. Add one under Service rates.`);
  if (!plan.lines.length && !plan.unpriced.length) problems.push("Nothing to bill: these are returned goods, reworked without a charge to the customer.");

  const svcIds = [...new Set(plan.lines.map(l => l.serviceItemId))];
  const svc = svcIds.length ? await db.select().from(apItems).where(and(eq(apItems.orgId, orgId), inArray(apItems.id, svcIds))) : [];
  const svcBy = new Map(svc.map(s => [s.id, s]));
  for (const id of svcIds) {
    const s = svcBy.get(id);
    if (!s) problems.push("A service item on a rate no longer exists.");
    else if (kindOf(s.productType).tracked) problems.push(`${s.name} is a stocked item and cannot be billed here.`);
    else if (!itemCanBeSold(s)) problems.push(`${s.name} cannot be sold.`);
    else if (!s.incomeAccountId) problems.push(`${s.name} has no income account. Set one on the item first.`);
  }

  // One invoice, one currency: a customer whose currency is not the books' own is invoiced from the New Invoice form instead.
  const [cust] = await db.select({ terms: customersTable.paymentTerms }).from(customersTable).where(and(eq(customersTable.id, partyId), eq(customersTable.orgId, orgId))).limit(1);
  const ccy = await foreignCurrencyProblem(orgId, partyId, party.name);
  if (ccy) problems.push(ccy);

  const orders = await ordersOfLots(orgId, [...new Set(open.map(r => r.lotId))]);
  const refs = [...new Set(open.map(r => orders.get(r.lotId)?.customerRef ?? null))];

  const chosen = await taxChoice(orgId, tax.choice);
  const nosByLine = new Map(facts.map(f => [f.lineId, f.deliveryNo]));
  const lines: InvoicePlanLine[] = plan.lines.map(pl => {
    const s = svcBy.get(pl.serviceItemId);
    const nos = [...new Set(pl.allocations.map(a => nosByLine.get(a.lineId)).filter(Boolean))].join(", ");
    const name = [s?.name ?? "Service", pl.work && `(${pl.work})`].filter(Boolean).join(" ");
    const rework = pl.allocations.some(a => charged.has(a.lineId)) ? " including chargeable rework" : "";
    return {
      ruleId: pl.ruleId, serviceItemId: pl.serviceItemId, serviceName: s?.name ?? "Service", uom: s?.baseUom ?? null,
      description: pl.minApplied ? `${name}: minimum charge (${nos})${rework}` : `${name}: ${roundQty(pl.qty)}${s?.baseUom ? ` ${s.baseUom}` : ""} (${nos})${rework}`,
      taxRateId: chosen ? chosen.taxRateId : s?.taxRateId ?? null, taxCodeId: chosen?.taxCodeId ?? null,
      qty: pl.minApplied ? 1 : pl.qty, rate: pl.minApplied ? pl.amount : pl.rate, amount: pl.amount, minApplied: pl.minApplied, basisLabel: RATE_BASES[pl.basis], allocations: pl.allocations,
    };
  });
  // Worked out by the function that posts it, so the preview and the invoice cannot differ.
  const asOf = isDay(tax.date) ? tax.date : new Date().toISOString().slice(0, 10);
  const priced = await withTax(orgId, lines.map(l => ({ amount: l.amount, taxRateId: l.taxRateId, taxCodeId: l.taxCodeId })), { isSale: true, asOf, pricing: "exclusive" });
  const posts = taxPostings(priced), total = round2(lines.reduce((s, l) => s + l.amount, 0));
  const taxes = [...posts.components.map(c => ({ label: `${c.name} (${c.rate}%)`, amount: c.amount })), ...(posts.control ? [{ label: "Sales tax", amount: posts.control }] : [])];
  return {
    taxes, grandTotal: round2(total + taxes.reduce((s, x) => s + x.amount, 0)),
    customer: { id: party.id, name: party.name }, deliveries: heads.map(h => ({ id: h.id, no: h.deliveryNo })), lines,
    total,
    unpriced: plan.unpriced.map(u => ({ goodsName: u.goodsName })),
    skipped: plan.skipped.map(s => { const f = facts.find(x => x.lineId === s.lineId)!; return { deliveryNo: f.deliveryNo, goodsName: f.goodsName, reason: "Returned goods, reworked without a charge" }; }),
    alreadyInvoiced: rows.length - open.length, problems, terms: { termsDays: cust?.terms ?? null },
    customerRef: refs.length === 1 ? refs[0] : null,
  };
}

export type InvoiceFromDeliveriesInput = { deliveryIds?: unknown; invoiceDate?: unknown; dueDate?: unknown; reference?: unknown; memo?: unknown; tax?: unknown };

/** Invoice the work done on delivered goods. Refuses (naming why) anything the plan reports; ties every line to its delivery or undoes itself. */
export async function invoiceFromDeliveries(orgId: string, input: InvoiceFromDeliveriesInput, actorId: string | null) {
  if (!isDay(input.invoiceDate)) fail("Give the invoice date as a real day (YYYY-MM-DD).");
  if (input.dueDate != null && input.dueDate !== "" && !isDay(input.dueDate)) fail("Give the due date as a real day (YYYY-MM-DD).");
  const plan = await planDeliveryInvoice(orgId, input.deliveryIds, { choice: input.tax, date: input.invoiceDate });
  if (plan.problems.length) fail(plan.problems[0]);

  const svc = await db.select().from(apItems).where(and(eq(apItems.orgId, orgId), inArray(apItems.id, plan.lines.map(l => l.serviceItemId))));
  const svcBy = new Map(svc.map(s => [s.id, s]));
  const dueDate = input.dueDate ? String(input.dueDate) : null;
  const entry = await postDocument(orgId, {
    type: "Invoice", date: input.invoiceDate as string,
    memo: input.memo ? String(input.memo).trim().slice(0, 500) : `Invoice for deliveries (${plan.deliveries.map(d => d.no).filter(Boolean).join(", ")})`,
    partyType: "Customer", partyId: plan.customer.id, partyLabel: plan.customer.name,
    dueDate, termsDays: dueDate ? null : plan.terms.termsDays, reference: input.reference ? String(input.reference).trim().slice(0, 64) : null,
    lines: plan.lines.map(l => {
      const s = svcBy.get(l.serviceItemId)!;
      return { accountId: s.incomeAccountId!, itemId: s.id, description: l.description, qty: l.qty, rate: l.rate, amount: l.amount, taxRateId: l.taxRateId, taxCodeId: l.taxCodeId };
    }),
  } as any, actorId);

  // Tie every delivery line to this invoice. If that cannot be completed, the invoice is removed again: an invoice the deliveries do
  // not know about would let the same goods be billed twice.
  try {
    for (const l of plan.lines) for (const a of l.allocations) {
      await createLink(orgId, { fromType: "CustomerDelivery", fromId: a.deliveryId, fromLineId: a.lineId, toType: "Invoice", toId: entry.id, relation: DELIVERY_INVOICE_RELATION, amount: a.amount, qty: a.qty, contextEntryId: entry.id }, actorId);
    }
  } catch (e) {
    console.error(`[delivery-invoice] could not tie ${entry.docNumber} to its deliveries; removing the invoice`, e);
    try { await deleteDocument(orgId, entry.id, actorId); }
    catch (undo) {
      console.error("[delivery-invoice] COULD NOT remove the invoice after a failed link; delete it by hand:", entry.id, undo);
      fail(`Invoice ${entry.docNumber ?? ""} was created but could not be tied to the deliveries, and could not be removed automatically. Delete it before invoicing again.`);
    }
    if (isDup(e)) fail("Some of these deliveries were just invoiced by someone else. Nothing further was billed; reload and check.");
    throw e;
  }
  return { id: entry.id, docNumber: entry.docNumber, txnNo: entry.txnNo, total: plan.grandTotal, lines: plan.lines.length, deliveries: plan.deliveries.map(d => d.no) };
}
