/**
 * Estimates & Purchase Orders — non-posting trade documents, plus progress
 * invoicing.
 *
 * A trade document records intent (a quote / an order) with no GL impact.
 * Converting it creates the real posting document (Estimate → Invoice, PO →
 * Bill) through the shared documents engine. Crucially this supports PROGRESS
 * invoicing: a single estimate can be invoiced in stages — in full, by a
 * percentage, or line-by-line — as many times as needed. Each line tracks how
 * much has been invoiced (invoiced_amount) so remaining is always exact and can
 * never be over-invoiced, and every invoice is linked back to the estimate.
 */

import { billedNet, billedStatus } from "@/lib/accounting/trade-progress";
import { db } from "@/db";
import { tradeDocuments, tradeDocumentLines, apTaxRates, apItems, itemSupplierSkus, parties, projects, stockLocations } from "@/db/schema";
import { isTracked, itemCanBeSold } from "@/lib/inventory/item-kinds";
import { and, eq, inArray, desc, sql } from "drizzle-orm";
import { resolveDocNumber, type DocType } from "@/lib/accounting/numbering";
import { postDocument } from "@/lib/accounting/documents";
import { createLink } from "@/lib/accounting/links";
import { logEvent } from "@/lib/audit";
import { LedgerValidationError } from "@/lib/ledger";
import { resolveSalesOrderShipTo, shipToErrorOf } from "@/lib/customer-ship-to-server";
import { termsForDocument, type DocTerms } from "@/lib/party-terms";
import { sourcingErrorMessage } from "@/lib/inventory/sourcing-server";
import { roundQty } from "@/lib/inventory/round";
import { canonicalOrderUnit } from "@/lib/inventory/uom";
import { resolveLeadTimeDays, defaultRequestedDate, applyPromise, confirmationStatus, isIsoDate } from "@/lib/inventory/delivery-performance";
import { derivePoStage, type PoLineFacts } from "@/lib/accounting/po-workflow";
import { pendingResponseDocIds } from "@/lib/accounting/po-workflow-server";
import { today as localDay } from "@/lib/format";

export type TradeKind = "Estimate" | "PurchaseOrder" | "SalesOrder";

export type TradeLineInput = {
  accountId?: string | null; itemId?: string | null; description?: string | null;
  qty?: number | null; rate?: number | null; amount: number; taxRateId?: string | null;
  // Pack-level ordering: qty/rate are at this level; unitsPerOrderUnit converts
  // one order unit to the item's base UoM (for receiving & stock).
  orderUom?: string | null; packLevel?: string | null; unitsPerOrderUnit?: number | null; supplierSkuId?: string | null; skuId?: string | null;
  // The price as entered, per a possibly different unit (0094). rate is per ORDER unit.
  priceLevel?: string | null; priceUom?: string | null; unitsPerPriceUnit?: number | null; priceInput?: number | null;
  classId?: string | null; locationId?: string | null;   // dimensions carried from the order form
};
export type TradeDocInput = {
  docNumber?: string | null;
  partyType?: "Customer" | "Vendor" | null; partyId?: string | null; partyLabel?: string | null;
  issueDate: string; expiryDate?: string | null;
  currency?: string | null; exchangeRate?: number | null;
  memo?: string | null; lines?: TradeLineInput[];
  // PurchaseOrder only — the Sales Order this purchase is for. Drives the
  // Order Production Tracker; the supplyChainWatchdog reuses the existing
  // `expiryDate` field above (labeled "Delivery date" for POs) rather than a
  // separate expected-date column.
  salesOrderId?: string | null;
  // PurchaseOrder only (0139): the stock location the goods are delivered to. Null = the org's default location.
  shipToLocationId?: string | null;
  // SalesOrder only (0141): the customer's delivery address. Undefined = the
  // customer's default (if it has one); null / "" = none.
  customerShipToId?: string | null;
  // Incoterm + named place for THIS order (0142). Undefined = the party's own.
  incoterm?: string | null;
  incotermPlace?: string | null;
  // Estimate / SalesOrder only — the customer's project (must belong to that customer).
  projectId?: string | null;
  // The counterparty's own reference (0114): the customer's PO number on an
  // SO, the supplier's order confirmation number on a PO.
  partyRef?: string | null;
};
/** How much of the estimate/PO to invoice now. */
export type InvoicePlan = { full?: boolean; percent?: number; lines?: { lineId: string; amount: number }[] };

const round2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100;
const err = (m: string): never => { throw new LedgerValidationError(m); };

async function priceLines(orgId: string, lines: { amount: number; taxRateId?: string | null }[]) {
  const ids = [...new Set(lines.map(l => l.taxRateId).filter(Boolean) as string[])];
  const rates = ids.length
    ? await db.select({ id: apTaxRates.id, rate: apTaxRates.rate }).from(apTaxRates)
        .where(and(eq(apTaxRates.orgId, orgId), inArray(apTaxRates.id, ids)))
    : [];
  const rateById = new Map(rates.map(r => [r.id, Number(r.rate) || 0]));
  return lines.map(l => {
    const net = round2(l.amount);
    const tax = round2(net * (l.taxRateId ? (rateById.get(l.taxRateId) ?? 0) : 0) / 100);
    return { net, tax };
  });
}

export async function createTradeDoc(orgId: string, kind: TradeKind, input: TradeDocInput, actorId: string | null) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.issueDate)) err("A valid date is required.");
  // A trade document has no ledger impact until it's converted (Estimate →
  // Invoice, PurchaseOrder → Bill), so an item line needs no resolved account
  // yet — only an account-only line (no item behind it) is defined purely by
  // its account and must have one. Defense in depth: components/new-document-
  // form.tsx enforces the same rule client-side, but a direct API call must
  // not be able to silently drop a line the form would have kept.
  const raw = (input.lines ?? []).filter(l => (l.accountId || l.itemId) && round2(l.amount) !== 0);
  if (raw.length === 0) err("Add at least one line with an account (or a product/service) and amount.");
  if (!input.partyId && !input.partyLabel) err(kind === "PurchaseOrder" ? "Select a supplier." : "Select a customer.");
  // Every order unit must be one of our units or pack types: that is what makes
  // it translatable into an EDI unit code, and what stops "10 of something"
  // being booked with nothing to say what the something is. The form only ever
  // offers known values; this stops a direct API call.
  const unknownUnit = raw.findIndex(l => l.orderUom && !canonicalOrderUnit(l.orderUom));
  if (unknownUnit >= 0) err(`Line ${unknownUnit + 1}: "${raw[unknownUnit].orderUom}" is not a known unit or pack type.`);

  // Ship-to (0139, PurchaseOrder only): where the goods are to be delivered. A
  // client-supplied id, so it must be one of THIS org's active locations. Null
  // means the org's default location, which is what every earlier PO meant.
  let shipToLocationId: string | null = null;
  if (kind === "PurchaseOrder" && input.shipToLocationId) {
    const [loc] = await db.select({ id: stockLocations.id, status: stockLocations.status }).from(stockLocations)
      .where(and(eq(stockLocations.id, input.shipToLocationId), eq(stockLocations.orgId, orgId))).limit(1);
    if (!loc) err("That ship-to location was not found.");
    if (loc.status !== "Active") err("That ship-to location is inactive.");
    shipToLocationId = loc.id;
  }

  // Delivery address (0141, SalesOrder only): an active address of THIS customer.
  let customerShipToId: string | null = null;
  if (kind === "SalesOrder") {
    try { customerShipToId = await resolveSalesOrderShipTo(orgId, input.partyId, input.customerShipToId); }
    catch (e) { const s = shipToErrorOf(e); if (s) err(s.message); throw e; }
  }

  // Trading terms (0142), COPIED from the party so a later change to the party
  // never rewrites what this order said. Only the Incoterm can differ per order.
  let partyTerms: any = null;
  if (input.partyId) {
    [partyTerms] = await db.select({ paymentTerms: parties.paymentTerms, discountPercent: parties.discountPercent, discountDays: parties.discountDays, incoterm: parties.incoterm, incotermPlace: parties.incotermPlace })
      .from(parties).where(and(eq(parties.id, input.partyId), eq(parties.orgId, orgId))).limit(1);
  }
  const docTerms = termsForDocument(partyTerms, { incoterm: input.incoterm, incotermPlace: input.incotermPlace });
  if ("error" in docTerms) err(docTerms.error);
  const terms = (docTerms as { terms: DocTerms }).terms;

  // A Purchase Order commits to buying, so the sourcing decision has to exist
  // before the commitment does — not later, at the Bill, when the goods are
  // already on their way. Checked against the UNFILTERED lines, not `raw`, so a
  // line naming an item is judged even while its amount is still zero.
  const sourcingErr = await sourcingErrorMessage(orgId, kind, input.partyId, input.lines ?? []);
  if (sourcingErr) err(sourcingErr);
  // R-07: a Sales Order commits to selling, so an item switched off for sale
  // is refused here, before the commitment — not later at the shipment.
  if (kind === "SalesOrder") {
    const ids = [...new Set((input.lines ?? []).map((l: any) => l.itemId).filter(Boolean) as string[])];
    if (ids.length) {
      const rows = await db.select({ name: apItems.name, productType: apItems.productType, canBeSold: apItems.canBeSold }).from(apItems)
        .where(and(eq(apItems.orgId, orgId), inArray(apItems.id, ids)));
      const bad = rows.filter(r => !itemCanBeSold(r));
      if (bad.length) err(`${bad.map(r => r.name).slice(0, 3).join(", ")} ${bad.length === 1 ? "is" : "are"} set as not for sale. Turn on "Can be sold" on the item to sell it.`);
    }
  }

  // Sales-document refactor, Phase 2 (2026-10-21): Estimate is item-only, like
  // Invoice/SalesReceipt/CreditNote/RefundReceipt in lib/accounting/documents.ts.
  // It converts to an Invoice unchanged (convertTradeDoc), so an account-only
  // line here would become the exact Chart-of-Accounts line that conversion is
  // meant never to produce. Checked against `raw` (post-filter), matching that
  // function's own "defense in depth" comment above: the client already hides
  // the account column for Estimate, this just stops a direct API call from
  // bypassing it.
  if (kind === "Estimate") {
    const bad = raw.filter(l => !l.itemId);
    if (bad.length) err("Every line needs a product or service — Estimates can no longer use a Chart of Accounts line directly.");
  }

  // A project belongs to exactly one customer; refuse one that is not this customer's.
  let projectId: string | null = null;
  if ((kind === "Estimate" || kind === "SalesOrder") && input.projectId) {
    const [pr] = await db.select({ customerId: projects.customerId }).from(projects)
      .where(and(eq(projects.id, input.projectId), eq(projects.orgId, orgId))).limit(1);
    if (!pr) err("That project was not found.");
    if (input.partyId && pr.customerId !== input.partyId) err("That project belongs to a different customer.");
    projectId = input.projectId;
  }
  const priced = await priceLines(orgId, raw);
  const subtotal = round2(priced.reduce((s, l) => s + l.net, 0));
  const taxTotal = round2(priced.reduce((s, l) => s + l.tax, 0));
  const total = round2(subtotal + taxTotal);
  const docNumber = await resolveDocNumber(orgId, kind as DocType, input.docNumber);
  const requestedDates = await requestedDatesFor(orgId, kind, input, raw);

  const [doc] = await db.insert(tradeDocuments).values({
    orgId, kind, docNumber,
    partyType: input.partyType ?? null, partyId: input.partyId ?? null, partyLabel: input.partyLabel ?? null,
    issueDate: input.issueDate, expiryDate: input.expiryDate ?? null,
    currency: input.currency ?? null, exchangeRate: input.exchangeRate != null ? String(input.exchangeRate) : null,
    status: "Open", memo: input.memo?.trim() || null,
    subtotal: subtotal.toFixed(2), taxTotal: taxTotal.toFixed(2), total: total.toFixed(2),
    salesOrderId: kind === "PurchaseOrder" ? (input.salesOrderId || null) : null,
    shipToLocationId,
    customerShipToId,
    paymentTermsDays: terms.paymentTermsDays, discountPercent: terms.discountPercent, discountDays: terms.discountDays,
    incoterm: terms.incoterm, incotermPlace: terms.incotermPlace,
    projectId,
    partyRef: input.partyRef?.trim() || null,
    createdBy: actorId,
  }).returning();

  try {
    await db.insert(tradeDocumentLines).values(raw.map((l, i) => {
      const upo = l.unitsPerOrderUnit != null && Number(l.unitsPerOrderUnit) > 0 ? Number(l.unitsPerOrderUnit) : 1;
      // A QUANTITY: 6dp like every quantity column (CLAUDE.md, 0088) — this
      // was round2, which stored 3 × 0.33333 kg bags as 1.00 kg on order.
      const orderedBase = roundQty((Number(l.qty) || 0) * upo);
      return {
        orgId, documentId: doc.id, lineNo: i + 1,
        // `|| null`, not `?? null`: the form used to guarantee accountId was
        // non-empty here, so it was always sent as either a real uuid or
        // omitted entirely. Now that an item line may reach this insert with
        // no resolved account, the client sends the empty string its inputs
        // default to — `?? null` leaves that as "", and Postgres refuses ""
        // for a uuid column ("invalid input syntax for type uuid: ''").
        accountId: l.accountId || null, itemId: l.itemId ?? null, description: l.description ?? null,
        qty: l.qty != null ? String(l.qty) : null, rate: l.rate != null ? String(l.rate) : null,
        amount: priced[i].net.toFixed(2), taxRateId: l.taxRateId ?? null, taxAmount: priced[i].tax.toFixed(2),
        orderUom: canonicalOrderUnit(l.orderUom) ?? null, packLevel: l.packLevel ?? null,
        unitsPerOrderUnit: String(upo), supplierSkuId: l.supplierSkuId ?? null, skuId: l.skuId ?? null,
        priceLevel: l.priceLevel ?? null, priceUom: l.priceUom ?? null,
        unitsPerPriceUnit: l.unitsPerPriceUnit != null && Number(l.unitsPerPriceUnit) > 0 ? String(l.unitsPerPriceUnit) : null,
        priceInput: l.priceInput != null && isFinite(Number(l.priceInput)) ? String(l.priceInput) : null,
        classId: l.classId ?? null, locationId: l.locationId ?? null,
        orderedBaseQty: String(orderedBase),
        requestedDate: requestedDates[i],
      };
    }));
  } catch (e) {
    await db.delete(tradeDocuments).where(eq(tradeDocuments.id, doc.id)).catch(delErr =>
      console.error(`[trade-documents] ORPHAN header ${doc.id} could not be removed:`, delErr));
    throw e;
  }
  logEvent({ orgId, eventType: "document_created", docType: "trade", docId: doc.id, actorId, meta: { sourceType: kind, docNumber } })
    .catch(e => console.error("[audit] document_created (trade) failed:", e));
  return { id: doc.id, docNumber, total };
}

/**
 * The date each new line is REQUESTED for (0114) — what delivery performance is
 * later measured against when no promise is ever recorded. A header delivery
 * date wins (the buyer named it); a purchase line without one falls back to
 * order date + lead time, the item's supplier link first, then the supplier's
 * own default. An Estimate commits to no delivery, so it gets none.
 */
async function requestedDatesFor(orgId: string, kind: TradeKind, input: TradeDocInput, lines: TradeLineInput[]): Promise<(string | null)[]> {
  if (kind === "Estimate") return lines.map(() => null);
  if (kind === "SalesOrder" || isIsoDate(input.expiryDate) || !input.partyId) {
    return lines.map(() => defaultRequestedDate(input.issueDate, input.expiryDate, null));
  }
  const supplierId = input.partyId;
  const [sup] = await db.select({ leadTimeDays: parties.leadTimeDays }).from(parties)
    .where(and(eq(parties.orgId, orgId), eq(parties.id, supplierId))).limit(1);
  const itemIds = [...new Set(lines.map(l => l.itemId).filter(Boolean) as string[])];
  const links = itemIds.length
    ? await db.select({ id: itemSupplierSkus.id, itemId: itemSupplierSkus.itemId, leadTimeDays: itemSupplierSkus.leadTimeDays, isPreferred: itemSupplierSkus.isPreferred })
        .from(itemSupplierSkus)
        .where(and(eq(itemSupplierSkus.orgId, orgId), eq(itemSupplierSkus.supplierId, supplierId), inArray(itemSupplierSkus.itemId, itemIds)))
    : [];
  return lines.map(l => {
    const link = links.find(k => l.supplierSkuId && k.id === l.supplierSkuId)
      ?? links.filter(k => k.itemId === l.itemId).sort((a, b) => Number(b.isPreferred) - Number(a.isPreferred))[0];
    return defaultRequestedDate(input.issueDate, null, resolveLeadTimeDays(link?.leadTimeDays, sup?.leadTimeDays));
  });
}

export type ConfirmInput = {
  partyRef?: string | null;
  promisedDate?: string | null;          // applied to every line without its own
  lines?: { lineId: string; promisedDate: string | null }[];
  markSent?: boolean;
  confirmed?: boolean;                   // true = counterparty has confirmed
};

/**
 * Record the counterparty's confirmation of a PO / SO (0114): their reference,
 * the delivery date they committed to — per line, or one date for all — and
 * whether it is merely sent or actually confirmed. A promise that moves is
 * counted (applyPromise); the first promise is never overwritten. Allowed while
 * the order is still open, because a promise usually moves AFTER delivery has
 * started; nothing here touches quantities or money.
 */
export async function confirmTradeDoc(orgId: string, id: string, input: ConfirmInput, actorId: string | null) {
  const [doc] = await db.select().from(tradeDocuments).where(and(eq(tradeDocuments.id, id), eq(tradeDocuments.orgId, orgId))).limit(1);
  if (!doc) err("Document not found.");
  if (doc.kind === "Estimate") err("An estimate commits to no delivery — confirm the order it becomes instead.");
  if (input.promisedDate && !isIsoDate(input.promisedDate)) err("Promised date must be a valid date.");
  const headerPromise = input.promisedDate || null;

  const lines = await db.select().from(tradeDocumentLines)
    .where(and(eq(tradeDocumentLines.documentId, id), eq(tradeDocumentLines.orgId, orgId)));
  const perLine = new Map((input.lines ?? []).map(x => [x.lineId, x.promisedDate || null]));
  for (const lineId of perLine.keys()) if (!lines.some(l => l.id === lineId)) err("A line does not belong to this order.");

  // Validate every promise before writing any (neon-http has no transactions).
  const updates = lines.map(l => {
    const next = perLine.has(l.id) ? perLine.get(l.id)! : (input.promisedDate !== undefined ? headerPromise : l.promisedDate ?? null);
    try { return { line: l, upd: applyPromise(l, next) }; }
    catch (e: any) { return err(e.message); }
  }).filter(x => x.upd.promisedDate !== (x.line.promisedDate ?? null));

  for (const { line, upd } of updates) {
    await db.update(tradeDocumentLines).set(upd).where(eq(tradeDocumentLines.id, line.id));
  }
  const now = new Date();
  const header: Partial<typeof tradeDocuments.$inferInsert> = { updatedAt: now };
  if (input.partyRef !== undefined) header.partyRef = input.partyRef?.trim() || null;
  if (input.promisedDate !== undefined) header.promisedDate = headerPromise;
  if (input.markSent && !doc.sentAt) header.sentAt = now;
  if (input.confirmed === true && !doc.confirmedAt) { header.confirmedAt = now; header.confirmedBy = actorId; if (!doc.sentAt) header.sentAt = now; }
  if (input.confirmed === false) { header.confirmedAt = null; header.confirmedBy = null; }
  await db.update(tradeDocuments).set(header).where(eq(tradeDocuments.id, id));

  logEvent({ orgId, eventType: "document_edited", docType: "trade", docId: id, actorId,
    meta: { sourceType: doc.kind, docNumber: doc.docNumber, action: "confirmation", promiseChanges: updates.length } })
    .catch(e => console.error("[audit] trade confirmation failed:", e));
  const confirmedAt = "confirmedAt" in header ? header.confirmedAt : doc.confirmedAt;
  return { id, status: confirmationStatus({ sentAt: header.sentAt ?? doc.sentAt, confirmedAt }), promiseChanges: updates.length };
}

/** Delete a trade doc — allowed until it has been fulfilled/converted. */
export async function deleteTradeDoc(orgId: string, id: string, actorId: string | null) {
  const [doc] = await db.select().from(tradeDocuments).where(and(eq(tradeDocuments.id, id), eq(tradeDocuments.orgId, orgId))).limit(1);
  if (!doc) err("Document not found.");
  if (doc.convertedEntryId || doc.status === "Closed" || doc.status === "Partial") err("This document has already been billed/invoiced — delete those first.");
  const lines = await db.select().from(tradeDocumentLines).where(eq(tradeDocumentLines.documentId, id));
  const progressed = lines.some(l => Number(l.receivedQty) > 0 || Number(l.billedQty) > 0 || Number(l.invoicedAmount) > 0);
  if (progressed) err("This document has receipts/shipments or bills against it — void those first.");
  // Lines are removed here, explicitly. db/schema.ts declares the document_id FK with ON DELETE CASCADE, but no
  // migration ever created that foreign key, so a database built from migrations does not cascade: deleting only
  // the header left orphan lines, which then blocked deleting the item ("in use by N order lines") with no
  // document to remove (found by the MSQ cycle test, 2026-11-23). Delete the children first; the header last.
  await db.delete(tradeDocumentLines).where(and(eq(tradeDocumentLines.documentId, id), eq(tradeDocumentLines.orgId, orgId)));
  await db.delete(tradeDocuments).where(and(eq(tradeDocuments.id, id), eq(tradeDocuments.orgId, orgId)));
  logEvent({ orgId, eventType: "document_deleted", docType: "trade", docId: id, actorId, meta: { sourceType: doc.kind, docNumber: doc.docNumber } })
    .catch(e => console.error("[audit] document_deleted (trade) failed:", e));
  return { id, deleted: true };
}

export async function listTradeDocs(orgId: string, kind: TradeKind, today: string = localDay()) {
  const rows = await db.select().from(tradeDocuments)
    .where(and(eq(tradeDocuments.orgId, orgId), eq(tradeDocuments.kind, kind)))
    .orderBy(desc(tradeDocuments.createdAt));
  const ids = rows.map(r => r.id);
  // Stage (0117) is derived per row from the lines' receipts plus the commitment
  // facts — see lib/accounting/po-workflow.ts. Estimates have no delivery to track.
  // Purchase orders only: a sales order keeps its customer-commitment status (the list maps it
  // onto the same chip), because "received" wording and receipts do not describe a shipment.
  const staged = kind === "PurchaseOrder" && ids.length > 0;
  const stageLines = staged
    ? await db.select({
        documentId: tradeDocumentLines.documentId, orderedBaseQty: tradeDocumentLines.orderedBaseQty, receivedQty: tradeDocumentLines.receivedQty,
        closed: tradeDocumentLines.closed, requestedDate: tradeDocumentLines.requestedDate, promisedDate: tradeDocumentLines.promisedDate,
      }).from(tradeDocumentLines).where(inArray(tradeDocumentLines.documentId, ids))
    : [];
  const pending = staged ? await pendingResponseDocIds(orgId, ids) : new Set<string>();
  const linesByDoc = new Map<string, PoLineFacts[]>();
  for (const l of stageLines) {
    const arr = linesByDoc.get(l.documentId) ?? [];
    arr.push({ orderedBaseQty: Number(l.orderedBaseQty), receivedQty: Number(l.receivedQty), closed: l.closed, requestedDate: l.requestedDate, promisedDate: l.promisedDate });
    linesByDoc.set(l.documentId, arr);
  }
  const amounts = ids.length
    ? await db.select({
        documentId: tradeDocumentLines.documentId, amount: tradeDocumentLines.amount, invoicedAmount: tradeDocumentLines.invoicedAmount,
        billedQty: tradeDocumentLines.billedQty, orderedBaseQty: tradeDocumentLines.orderedBaseQty,
      }).from(tradeDocumentLines).where(inArray(tradeDocumentLines.documentId, ids))
    : [];
  const aggById = new Map<string, { net: number; invoiced: number }>();
  for (const l of amounts) {
    const a = aggById.get(l.documentId) ?? { net: 0, invoiced: 0 };
    aggById.set(l.documentId, { net: a.net + Number(l.amount), invoiced: a.invoiced + billedNet(l) });
  }
  return rows.map(r => {
    const a = aggById.get(r.id) ?? { net: Number(r.subtotal), invoiced: 0 };
    const remaining = round2(a.net - a.invoiced);
    return {
      id: r.id, docNumber: r.docNumber, partyLabel: r.partyLabel,
      issueDate: r.issueDate, expiryDate: r.expiryDate, currency: r.currency,
      total: Number(r.total), status: billedStatus(r.status, a.net, a.invoiced),
      invoicedNet: round2(a.invoiced), netTotal: round2(a.net), remainingNet: remaining,
      pct: a.net > 0 ? Math.round((a.invoiced / a.net) * 100) : 0,
      salesOrderId: r.salesOrderId ?? null,
      partyRef: r.partyRef ?? null, promisedDate: r.promisedDate ?? null,
      confirmation: confirmationStatus(r),
      stage: staged ? derivePoStage({
        manualStage: r.stage, sentAt: r.sentAt, confirmedAt: r.confirmedAt, rejectedAt: r.rejectedAt,
        hasPendingResponse: pending.has(r.id), lines: linesByDoc.get(r.id) ?? [],
      }, today) : null,
      manualStage: r.stage ?? null,
      rejectReason: r.rejectReason ?? null,
      sentAt: r.sentAt ? r.sentAt.toISOString() : null,
      lineCount: (linesByDoc.get(r.id) ?? []).length,
    };
  });
}

/** The lines of a trade document with per-line remaining (for the progress dialog). */
export async function tradeDocLines(orgId: string, id: string) {
  const lines = await db.select().from(tradeDocumentLines)
    .where(and(eq(tradeDocumentLines.documentId, id), eq(tradeDocumentLines.orgId, orgId)))
    .orderBy(tradeDocumentLines.lineNo);
  return lines.map(l => ({
    id: l.id, description: l.description, amount: Number(l.amount),
    invoiced: billedNet(l), remaining: round2(Number(l.amount) - billedNet(l)),
    taxRateId: l.taxRateId,
    orderedBaseQty: Number(l.orderedBaseQty), receivedQty: Number(l.receivedQty), closed: l.closed,
    requestedDate: l.requestedDate, promisedDate: l.promisedDate,
    originalPromisedDate: l.originalPromisedDate, promiseRevisions: l.promiseRevisions,
  }));
}

/**
 * Convert / progress-invoice a trade document. `plan` decides how much of each
 * line to invoice now (full, a percentage of remaining, or explicit per-line
 * amounts). Repeatable until nothing remains.
 */
export async function convertTradeDoc(orgId: string, id: string, actorId: string | null, plan: InvoicePlan = { full: true }) {
  const [doc] = await db.select().from(tradeDocuments)
    .where(and(eq(tradeDocuments.id, id), eq(tradeDocuments.orgId, orgId))).limit(1);
  if (!doc) err("Document not found.");
  if (doc.kind === "SalesOrder") err("Sales Orders are fulfilled via Shipping, then invoiced from the shipment — not converted directly.");
  if (doc.status === "Closed") err("This document is already fully invoiced.");

  const lines = await db.select().from(tradeDocumentLines)
    .where(and(eq(tradeDocumentLines.documentId, id), eq(tradeDocumentLines.orgId, orgId)))
    .orderBy(tradeDocumentLines.lineNo);

  const byId = plan.lines ? new Map(plan.lines.map(p => [p.lineId, round2(p.amount)])) : null;
  const pct = plan.percent != null ? Math.max(0, Math.min(100, plan.percent)) : null;

  const take = lines.map(l => {
    const remaining = round2(Number(l.amount) - billedNet(l));
    let net: number;
    if (byId) net = round2(Math.min(byId.get(l.id) ?? 0, remaining));
    else if (pct != null) net = round2(remaining * pct / 100);
    else net = remaining; // full
    if (net > remaining + 0.005) err("Cannot invoice more than the remaining amount on a line.");
    return { line: l, net: Math.max(0, net), remaining };
  }).filter(t => t.net > 0);

  if (take.length === 0) err("Nothing left to invoice on this document.");

  // A PO line for a STOCKED item cannot be billed straight from the PO. The
  // bill would post Dr Inventory with no lot behind it — and if the goods were
  // also received, stock is counted twice and GR/IR never clears (this happened
  // on a real tenant: BILL-0004). Stock goes Receive → Bill from receipt, the
  // only route that keeps the lots, GRNI and the GL in step.
  if (doc.kind === "PurchaseOrder") {
    const itemIds = [...new Set(take.map(t => t.line.itemId).filter(Boolean) as string[])];
    if (itemIds.length) {
      const items = await db.select({ id: apItems.id, name: apItems.name, productType: apItems.productType })
        .from(apItems).where(and(eq(apItems.orgId, orgId), inArray(apItems.id, itemIds)));
      const stocked = items.filter(i => isTracked(i.productType));
      if (stocked.length) {
        err(`${stocked.map(i => i.name).slice(0, 3).join(", ")}${stocked.length > 3 ? " and others" : ""} ${stocked.length === 1 ? "is a stocked item" : "are stocked items"} — receive the goods first (Supply Chain → Goods Receipts), then create the bill from the receipt.`);
      }
    }
  }

  const targetType: DocType = doc.kind === "Estimate" ? "Invoice" : "Bill";
  const entry = await postDocument(orgId, {
    type: targetType,
    date: new Date().toISOString().slice(0, 10),
    memo: `From ${doc.kind === "Estimate" ? "estimate" : "purchase order"} ${doc.docNumber ?? ""}`.trim(),
    partyType: doc.partyType as any, partyId: doc.partyId, partyLabel: doc.partyLabel,
    projectId: doc.kind === "Estimate" ? doc.projectId ?? undefined : undefined,
    currency: doc.currency, exchangeRate: doc.exchangeRate != null ? Number(doc.exchangeRate) : null,
    // itemId travels along even when the trade line's own accountId is empty —
    // postDocument resolves an item's account fresh (buildSalesPurchaseLines'
    // accountFor), so an item ordered before its accounting setup was finished
    // still converts cleanly once that setup exists, without trade-documents.ts
    // duplicating that resolution itself.
    // qty travels too: the posting engine only issues stock (and books cost of sales)
    // for a line that carries a quantity, so an amount-only line sold a stocked item
    // without taking it out of stock. A partial invoice carries the same share of
    // the quantity as of the amount.
    lines: take.map(t => {
      const lineQty = Number(t.line.qty) || 0, lineAmt = Number(t.line.amount) || 0;
      const qty = lineQty > 0 && lineAmt > 0 ? Math.round(lineQty * (t.net / lineAmt) * 1e6) / 1e6 : undefined;
      return {
        accountId: t.line.accountId ?? undefined, itemId: t.line.itemId ?? undefined, description: t.line.description, amount: t.net, tradeLineId: t.line.id,
        ...(qty ? { qty, rate: Math.round((t.net / qty) * 1e6) / 1e6, unitsPerOrderUnit: Number(t.line.unitsPerOrderUnit) || 1 } : {}),
        taxRateId: t.line.taxRateId, classId: t.line.classId ?? undefined, locationId: t.line.locationId ?? undefined,
      };
    }),
  }, actorId);

  // Advance each line's invoiced amount.
  for (const t of take) {
    await db.update(tradeDocumentLines)
      .set({ invoicedAmount: round2(Number(t.line.invoicedAmount) + t.net).toFixed(2) })
      .where(eq(tradeDocumentLines.id, t.line.id));
  }

  // Recompute document status from the fresh totals.
  const totalNet = round2(lines.reduce((s, l) => s + Number(l.amount), 0));
  const invoicedNet = round2(lines.reduce((s, l) => s + billedNet(l), 0) + take.reduce((s, t) => s + t.net, 0));
  const status = invoicedNet >= totalNet - 0.005 ? "Closed" : invoicedNet > 0.005 ? "Partial" : "Open";
  await db.update(tradeDocuments)
    .set({ status, convertedEntryId: doc.convertedEntryId ?? entry.id, updatedAt: new Date() })
    .where(eq(tradeDocuments.id, id));

  // Link the trade document → the posted document.
  const priced = await priceLines(orgId, take.map(t => ({ amount: t.net, taxRateId: t.line.taxRateId })));
  const linkedAmount = round2(priced.reduce((s, p) => s + p.net + p.tax, 0));
  await createLink(orgId, {
    fromType: doc.kind, fromId: id, toType: targetType, toId: entry.id,
    relation: doc.kind === "Estimate" ? "progress_invoice" : "po_bill", amount: linkedAmount,
  }, actorId);

  return { convertedTo: targetType, docNumber: entry.docNumber, txnNo: entry.txnNo, entryId: entry.id, status, invoicedNet, remainingNet: round2(totalNet - invoicedNet) };
}
