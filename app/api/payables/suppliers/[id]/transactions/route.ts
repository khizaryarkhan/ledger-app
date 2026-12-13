/**
 * Unified transactions for ONE supplier — every document type that names this
 * supplier, in one chronological feed (QBO's Vendor → Transaction List). The
 * feed itself lives in lib/payables/transactions.ts, shared with the
 * all-suppliers Expense transactions list so the two cannot disagree.
 *
 * GET /api/payables/suppliers/[id]/transactions
 */

import { db } from "@/db";
import { apSuppliers } from "@/db/schema";
import { requireOrg, ok, bad } from "@/lib/api";
import { and, eq } from "drizzle-orm";
import { loadSupplierTransactions } from "@/lib/payables/transactions";

export type { SupplierTxn } from "@/lib/payables/transactions";

export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const { error, orgId } = await requireOrg();
  if (error) return error;

  const [supplier] = await db.select({ id: apSuppliers.id, currency: apSuppliers.currency })
    .from(apSuppliers)
    .where(and(eq(apSuppliers.id, params.id), eq(apSuppliers.orgId, orgId!)))
    .limit(1);
  if (!supplier) return bad("Supplier not found", 404);

  return ok(await loadSupplierTransactions(orgId!, supplier.id, supplier.currency || "EUR"));
}
