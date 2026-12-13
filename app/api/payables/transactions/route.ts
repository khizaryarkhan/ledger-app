/**
 * Every supplier-side transaction of the organisation in one list — QBO's
 * "Expense transactions". Same feed as a supplier's own Transaction list
 * (lib/payables/transactions.ts), without the supplier filter, with each row
 * carrying its payee.
 *
 * GET /api/payables/transactions
 */

import { db } from "@/db";
import { organisations } from "@/db/schema";
import { requireOrg, ok } from "@/lib/api";
import { eq } from "drizzle-orm";
import { loadSupplierTransactions } from "@/lib/payables/transactions";

export async function GET() {
  const { error, orgId } = await requireOrg();
  if (error) return error;

  const [org] = await db.select({ currency: organisations.currency }).from(organisations).where(eq(organisations.id, orgId!)).limit(1);
  return ok(await loadSupplierTransactions(orgId!, null, org?.currency || "EUR"));
}
