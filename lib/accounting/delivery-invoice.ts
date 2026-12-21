/**
 * The accounting side of customer deliveries. lib/dyeing never reads the ledger (a guard in tests/customer-stock-architecture.test.ts
 * enforces it), so anything that needs an invoice's number, or posts one, lives here.
 */

import { db } from "@/db";
import { and, eq, inArray } from "drizzle-orm";
import { journalEntries } from "@/db/schema";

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
