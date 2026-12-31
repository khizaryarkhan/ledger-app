// Duplicate protection for changes PAX Console proposes.
//
// Two layers share these rules:
//   1. proposal time: a change identical to one already waiting on a card is refused, so a
//      batch of requests (or a model that forgot what it raised) cannot stack the same record;
//   2. apply time: the database is asked once more right before the change runs, so a record
//      created since the card was made (by anyone, in any tab) is never created a second time.
//
// The keys are pure and tested. The database half only asks "does this exact thing exist?"
// and never decides what to do with the answer beyond refusing it, in words.

import { and, eq, isNull, ne, notInArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { accounts, apSuppliers, apTaxRates, customers, journalEntries, tradeDocumentLines, tradeDocuments } from "@/db/schema";
import { isPreparedRoute } from "@/lib/pax/dyeing/changes";

export const norm = (s: unknown): string => String(s ?? "").toLowerCase().replace(/\s+/g, " ").trim();

const DOC_PATH = /^\/api\/documents\/([A-Za-z]+)$/;
const PURCHASE: readonly string[] = ["Bill", "Expense", "VendorCredit", "BillPayment"];

const NAME_PATHS: Record<string, string> = {
  "/api/parties/customers": "customer",
  "/api/parties/suppliers": "supplier",
  "/api/accounting/accounts": "account",
  "/api/accounting/tax-rates": "tax rate",
};

const asObj = (b: unknown): Record<string, unknown> => (b && typeof b === "object" && !Array.isArray(b) ? (b as Record<string, unknown>) : {});

/**
 * What makes two proposals "the same thing". null = not something we guard (an edit, an email, a
 * note: repeating those is legitimate). Documents are the same by number, or by supplier reference
 * for purchases; named records by name.
 */
export function proposalKey(method: string, path: string, body: unknown): string | null {
  if (method.toUpperCase() !== "POST") return null;
  const p = path.replace(/\/+$/, "");
  const b = asObj(body);
  const doc = DOC_PATH.exec(p);
  if (doc) {
    const type = doc[1];
    const number = norm(b.docNumber);
    if (number) return `doc:${type}:no:${number}`;
    const ref = norm(b.reference);
    if (ref && PURCHASE.includes(type) && b.partyId) return `doc:${type}:ref:${String(b.partyId)}:${ref}`;
    // A payment has no number of its own: the same party, day and amount is the same payment.
    if ((type === "Payment" || type === "BillPayment") && b.partyId && b.date && Number.isFinite(Number(b.amount))) {
      return `pay:${type}:${String(b.partyId)}:${String(b.date)}:${Number(b.amount).toFixed(2)}:${allocationsKey(b.allocations)}`;
    }
    return null;
  }
  if (p === JOURNAL_PATH) return journalKey(b);
  if (p === PO_PATH) { const items = poItems(b); return b.partyId && items ? `po:${String(b.partyId)}:${String(b.issueDate)}:${items}` : null; }
  // A change to dye house work: the very same request twice is one request.
  if (isPreparedRoute("POST", p)) return `dyeing:${p}:${JSON.stringify(b)}`;
  const kind = NAME_PATHS[p];
  if (kind) {
    const name = norm(b.name ?? b.displayName);
    return name ? `name:${kind}:${name}` : null;
  }
  return null;
}

/** What a payment settles, order-independent, so two same-day payments of one amount to different bills stay distinct. */
export function allocationsKey(a: unknown): string {
  const rows = Array.isArray(a) ? (a as Record<string, unknown>[]) : [];
  return rows.map((x) => `${String(x?.targetId ?? "")}=${Number(x?.amount ?? 0).toFixed(2)}`).sort().join(",");
}

const JOURNAL_PATH = "/api/ledger/journal";
const PO_PATH = "/api/trade-documents/purchase-orders";

/** What an order asks for: each item and how much of it in base units, in any sequence. Empty when a line has no item. */
function poItems(b: Record<string, unknown>): string {
  const lines = Array.isArray(b.lines) ? (b.lines as Record<string, unknown>[]) : [];
  return lines.every((l) => l?.itemId) ? lines.map((l) => `${String(l.itemId)}=${((Number(l.qty) || 0) * (Number(l.unitsPerOrderUnit) || 1)).toFixed(4)}`).sort().join(",") : "";
}

/** A journal is the same by its number, else by date + memo + total debits. */
function journalKey(b: Record<string, unknown>): string | null {
  const number = norm(b.docNumber);
  if (number) return `journal:no:${number}`;
  const lines = Array.isArray(b.lines) ? (b.lines as Record<string, unknown>[]) : [];
  if (!b.entryDate || lines.length === 0) return null;
  const total = lines.reduce((s, l) => s + (Number(l?.debit) || 0), 0);
  return `journal:${String(b.entryDate)}:${norm(b.memo)}:${total.toFixed(2)}`;
}

/** Refuse a proposal that matches one already waiting in this conversation. */
export function pendingDuplicate(key: string | null, waitingKeys: readonly (string | null)[]): string | null {
  if (!key || !waitingKeys.includes(key)) return null;
  return "The same change is already waiting on a card. Apply or reject that card instead of raising another.";
}

/**
 * Ask the database whether the thing a proposal would create already exists. Returns the words
 * to refuse with, or null. Always scoped to the organisation.
 */
export async function duplicateRefusal(orgId: string, method: string, path: string, body: unknown): Promise<string | null> {
  if (!proposalKey(method, path, body)) return null;
  const p = path.replace(/\/+$/, "");
  const b = asObj(body);

  const doc = DOC_PATH.exec(p);
  if (doc) {
    const type = doc[1];
    const number = String(b.docNumber ?? "").trim();
    const ref = String(b.reference ?? "").trim();
    const live = and(eq(journalEntries.orgId, orgId), eq(journalEntries.sourceType, type), ne(journalEntries.status, "Reversed"));
    if (!number && (type === "Payment" || type === "BillPayment") && b.partyId && b.date) {
      const cents = Number(b.amount).toFixed(2);
      const [hit] = await db.select({ date: journalEntries.entryDate }).from(journalEntries)
        .where(and(live, eq(journalEntries.entryDate, String(b.date)), sql`${journalEntries.sourcePayload}->>'partyId' = ${String(b.partyId)}`, sql`(${journalEntries.sourcePayload}->>'amount')::numeric = ${cents}::numeric`, sql`coalesce(${journalEntries.sourcePayload}->'allocations', '[]'::jsonb) = ${JSON.stringify(Array.isArray(b.allocations) ? b.allocations : [])}::jsonb`)).limit(1);
      if (hit) return `A ${type === "Payment" ? "payment" : "supplier payment"} of ${cents} for that party on ${hit.date} already exists, so it was not recorded again.`;
      return null;
    }
    if (number) {
      const [hit] = await db.select({ date: journalEntries.entryDate }).from(journalEntries)
        .where(and(live, sql`upper(${journalEntries.docNumber}) = ${number.toUpperCase()}`)).limit(1);
      if (hit) return `${type} ${number} already exists (dated ${hit.date}), so it was not created again.`;
    } else if (ref && b.partyId && PURCHASE.includes(type)) {
      const [hit] = await db.select({ date: journalEntries.entryDate }).from(journalEntries)
        .where(and(live, sql`upper(${journalEntries.reference}) = ${ref.toUpperCase()}`, sql`${journalEntries.sourcePayload}->>'partyId' = ${String(b.partyId)}`)).limit(1);
      if (hit) return `A ${type} with reference ${ref} already exists for that supplier (dated ${hit.date}), so it was not created again.`;
    }
    return null;
  }

  if (p === JOURNAL_PATH) {
    const live = and(eq(journalEntries.orgId, orgId), eq(journalEntries.sourceType, "Manual"), ne(journalEntries.status, "Reversed"));
    const number = String(b.docNumber ?? "").trim();
    if (number) {
      const [hit] = await db.select({ date: journalEntries.entryDate }).from(journalEntries)
        .where(and(live, sql`upper(${journalEntries.docNumber}) = ${number.toUpperCase()}`)).limit(1);
      return hit ? `Journal ${number} already exists (dated ${hit.date}), so it was not posted again.` : null;
    }
    const memo = String(b.memo ?? "").trim();
    if (!memo || !b.entryDate) return null;
    const [hit] = await db.select({ n: journalEntries.docNumber }).from(journalEntries)
      .where(and(live, eq(journalEntries.entryDate, String(b.entryDate)), sql`lower(${journalEntries.memo}) = ${memo.toLowerCase()}`)).limit(1);
    return hit ? `A journal dated ${String(b.entryDate)} with that description already exists, so it was not posted again.` : null;
  }

  if (p === PO_PATH) {
    const day = String(b.issueDate ?? "");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
    const rows = await db.select({ id: tradeDocuments.id, no: tradeDocuments.docNumber, itemId: tradeDocumentLines.itemId, qty: tradeDocumentLines.qty, unitsPerOrderUnit: tradeDocumentLines.unitsPerOrderUnit }).from(tradeDocuments)
      .innerJoin(tradeDocumentLines, eq(tradeDocumentLines.documentId, tradeDocuments.id))
      .where(and(eq(tradeDocuments.orgId, orgId), eq(tradeDocuments.kind, "PurchaseOrder"), eq(tradeDocuments.issueDate, day), eq(tradeDocuments.partyId, String(b.partyId)),
        // One the supplier rejected, or that is over with, does not stand in the way of ordering again.
        isNull(tradeDocuments.rejectedAt), notInArray(tradeDocuments.status, ["Closed", "Cancelled", "Converted"])));
    const same = [...new Set(rows.map((r) => r.id))].find((id) => poItems({ lines: rows.filter((r) => r.id === id) }) === poItems(b));
    return same ? `The same order, ${rows.find((r) => r.id === same)!.no ?? "to that supplier"}, dated ${day}, already exists, so it was not made again.` : null;
  }
  if (!NAME_PATHS[p]) return null;

  const wanted = norm(b.name ?? b.displayName);
  const names = await namesFor(orgId, p);
  return names.some((n) => norm(n) === wanted)
    ? `A ${NAME_PATHS[p]} called "${String(b.name ?? b.displayName).trim()}" already exists, so it was not created again.`
    : null;
}

async function namesFor(orgId: string, path: string): Promise<string[]> {
  if (path === "/api/parties/customers") return (await db.select({ n: customers.name }).from(customers).where(eq(customers.orgId, orgId))).map((r) => r.n);
  if (path === "/api/parties/suppliers") {
    const rows = await db.select({ n: apSuppliers.name, d: apSuppliers.displayName }).from(apSuppliers).where(eq(apSuppliers.orgId, orgId));
    return rows.flatMap((r) => [r.n, r.d]).filter((x): x is string => !!x);
  }
  if (path === "/api/accounting/accounts") return (await db.select({ n: accounts.name }).from(accounts).where(eq(accounts.orgId, orgId))).map((r) => r.n);
  if (path === "/api/accounting/tax-rates") return (await db.select({ n: apTaxRates.name }).from(apTaxRates).where(eq(apTaxRates.orgId, orgId))).map((r) => r.n);
  return [];
}
