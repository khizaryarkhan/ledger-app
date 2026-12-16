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

import { and, eq, ne, sql } from "drizzle-orm";
import { db } from "@/db";
import { accounts, apSuppliers, apTaxRates, customers, journalEntries } from "@/db/schema";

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
    return null;
  }
  const kind = NAME_PATHS[p];
  if (kind) {
    const name = norm(b.name ?? b.displayName);
    return name ? `name:${kind}:${name}` : null;
  }
  return null;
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
