/**
 * The unified supplier-side transaction feed, shared by the per-supplier tab
 * (supplierId given) and the all-suppliers Expense transactions list
 * (supplierId null). One implementation, so the two can never disagree.
 *
 * Sources, and why each is read the way it is:
 *  - Bills: ap_bills.supplierId — already the bridge/mirror for BOTH native
 *    and QBO/Xero-synced bills (bridgeNativeBill), so this alone covers both.
 *  - Expense / Vendor Credit / Bill Payment: no bridge table of their own.
 *    They post natively via lib/accounting/documents.ts, which stamps
 *    nameType="Vendor"/nameId=<supplierId> on the document's control line, so
 *    for a NATIVE org they are read from journal_lines/journal_entries. A
 *    QBO/Xero-synced org has no local copy (only Bills are mirrored) — the
 *    query correctly returns nothing for them rather than guessing.
 *  - Purchase Orders: TWO real tables carry this concept (CLAUDE.md "known,
 *    deliberate duplication") — Payables' own purchase_orders and the
 *    trade_documents "PurchaseOrder" kind. Both are shown; only the former has
 *    a confirmed detail page.
 *  - Goods Receipts: goods_receipts.supplierId.
 */

import { db } from "@/db";
import {
  apSuppliers, apBills, purchaseOrders, tradeDocuments, goodsReceipts,
  journalEntries, journalLines,
} from "@/db/schema";
import { and, eq, inArray, type SQL } from "drizzle-orm";

export type SupplierTxn = {
  id: string;
  refId: string;
  txnDate: string;
  type: "Bill" | "Expense" | "Vendor Credit" | "Bill Payment" | "Purchase Order" | "Goods Receipt";
  number: string | null;
  amount: number;        // signed: positive = increases what we owe, negative = reduces it
  balance: number;        // open balance (unpaid bill) — always >= 0
  currency: string;
  status: string;
  memo: string | null;
  viewHref: string | null; // null = no confirmed detail page for this row yet
  /** Who the row is with. Set on the all-suppliers list; the per-supplier tab already knows. */
  payee?: string | null;
  payeeId?: string | null;
  /** Bills only: when payment is due (YYYY-MM-DD, as stored), net of tax, tax, and the approval state. */
  dueDate?: string | null;
  net?: number | null;
  tax?: number | null;
  approval?: string | null;
  meta?: Record<string, any>;
};

export const SUPPLIER_TXN_TYPES = ["Bill", "Expense", "Vendor Credit", "Bill Payment", "Purchase Order", "Goods Receipt"] as const;

/** Every supplier-side document of the org, or of one supplier when `supplierId` is given. */
export async function loadSupplierTransactions(
  orgId: string,
  supplierId: string | null,
  fallbackCurrency = "EUR",
): Promise<{ rows: SupplierTxn[]; counts: Record<string, number> }> {
  const only = (col: any): SQL | undefined => (supplierId ? eq(col, supplierId) : undefined);

  const [suppliers, bills, payablesPOs, nativePOs, grs, apJournalRows] = await Promise.all([
    supplierId
      ? Promise.resolve([] as { id: string; name: string }[])
      : db.select({ id: apSuppliers.id, name: apSuppliers.name }).from(apSuppliers).where(eq(apSuppliers.orgId, orgId)),
    db.select().from(apBills).where(and(eq(apBills.orgId, orgId), only(apBills.supplierId))),
    db.select().from(purchaseOrders).where(and(eq(purchaseOrders.orgId, orgId), only(purchaseOrders.supplierId))),
    db.select().from(tradeDocuments).where(and(eq(tradeDocuments.orgId, orgId), eq(tradeDocuments.kind, "PurchaseOrder"), only(tradeDocuments.partyId))),
    db.select().from(goodsReceipts).where(and(eq(goodsReceipts.orgId, orgId), only(goodsReceipts.supplierId))),
    db.select({
      entryId: journalEntries.id, docNumber: journalEntries.docNumber, entryDate: journalEntries.entryDate,
      sourceType: journalEntries.sourceType, status: journalEntries.status, memo: journalEntries.memo,
      debit: journalLines.debit, credit: journalLines.credit, currency: journalLines.currency,
      nameId: journalLines.nameId, nameLabel: journalLines.nameLabel,
    }).from(journalLines)
      .innerJoin(journalEntries, eq(journalLines.entryId, journalEntries.id))
      .where(and(
        eq(journalLines.orgId, orgId), eq(journalLines.nameType, "Vendor"), only(journalLines.nameId),
        inArray(journalEntries.sourceType, ["Expense", "VendorCredit", "BillPayment"]),
      )),
  ]);

  const nameOf = new Map(suppliers.map((s) => [s.id, s.name]));
  const who = (id: string | null | undefined, label?: string | null) =>
    supplierId ? {} : { payeeId: id ?? null, payee: (id && nameOf.get(id)) || label || null };

  const rows: SupplierTxn[] = [];

  // Bills. A native bill's real document lives in journal_entries (apBills is
  // only its mirror) and opens at /accounting/transactions/[entryId];
  // /payables/bills/[id] is the QBO/Xero-sync approval screen and cannot open it.
  for (const b of bills) {
    rows.push({
      id: `bill-${b.id}`, refId: b.id, txnDate: b.billDate || "", type: "Bill",
      number: b.billNumber, amount: b.total ?? 0, balance: Math.max(0, b.balance ?? 0),
      currency: b.currency || fallbackCurrency,
      status: b.accountingPaymentStatus ?? ((b.balance ?? 0) > 0 ? "Unpaid" : "Paid"),
      memo: b.privateNote,
      dueDate: b.dueDate || null, net: b.subtotal ?? 0, tax: b.taxTotal ?? 0, approval: b.approvalStatus,
      viewHref: b.source === "native" ? `/accounting/transactions/${b.entryId}` : `/payables/bills/${b.id}`,
      meta: { workflowStatus: b.workflowStatus, approvalStatus: b.approvalStatus },
      ...who(b.supplierId),
    });
  }

  // Expense / Vendor Credit / Bill Payment — native-only. Sign mirrors the
  // customer feed: Bill is "+", everything that reduces what's owed is "-".
  const AP_TYPE_LABEL: Record<string, SupplierTxn["type"]> = {
    Expense: "Expense", VendorCredit: "Vendor Credit", BillPayment: "Bill Payment",
  };
  const AP_SIGN: Record<string, 1 | -1> = { Expense: -1, VendorCredit: -1, BillPayment: -1 };
  for (const j of apJournalRows) {
    if (j.status === "Reversed") continue;
    const type = AP_TYPE_LABEL[j.sourceType];
    if (!type) continue;
    const magnitude = Math.abs(Number(j.debit) - Number(j.credit));
    rows.push({
      id: `je-${j.entryId}`, refId: j.entryId, txnDate: j.entryDate, type,
      number: j.docNumber, amount: AP_SIGN[j.sourceType] * magnitude, balance: 0,
      currency: j.currency || fallbackCurrency, status: "Posted", memo: j.memo,
      viewHref: `/accounting/transactions/${j.entryId}`,
      ...who(j.nameId, j.nameLabel),
    });
  }

  for (const po of payablesPOs) {
    rows.push({
      id: `po-${po.id}`, refId: po.id, txnDate: po.poDate || "", type: "Purchase Order",
      number: po.poNumber, amount: po.total ?? 0, balance: 0, currency: po.currency || fallbackCurrency,
      status: po.status, memo: po.notes, viewHref: `/payables/purchase-orders/${po.id}`,
      meta: { source: "payables" },
      ...who(po.supplierId),
    });
  }
  // Native trade-document POs: no confirmed standalone detail page, so read-only.
  for (const po of nativePOs) {
    rows.push({
      id: `tpo-${po.id}`, refId: po.id, txnDate: po.issueDate, type: "Purchase Order",
      number: po.docNumber, amount: Number(po.total) || 0, balance: 0, currency: po.currency || fallbackCurrency,
      status: po.status, memo: po.memo, viewHref: null,
      meta: { source: "trade_documents" },
      ...who(po.partyId),
    });
  }

  for (const gr of grs) {
    if (gr.status === "Reversed") continue;
    rows.push({
      id: `gr-${gr.id}`, refId: gr.id, txnDate: String(gr.receiptDate), type: "Goods Receipt",
      number: gr.receiptNo, amount: Number(gr.grirTotal) || 0, balance: 0, currency: gr.currency || fallbackCurrency,
      status: gr.status, memo: gr.notes, viewHref: null,
      ...who(gr.supplierId),
    });
  }

  rows.sort((a, b) => (a.txnDate < b.txnDate ? 1 : a.txnDate > b.txnDate ? -1 : 0));

  const counts: Record<string, number> = { total: rows.length };
  for (const t of SUPPLIER_TXN_TYPES) counts[t] = rows.filter((r) => r.type === t).length;
  return { rows, counts };
}
