/**
 * DELETE /api/customer-stock/[id]  → void a receipt of customer-owned goods
 * Allowed only while the goods are exactly as received (nothing used, converted or allocated).
 */

import { requireOrg, ok, bad, canPostInventoryTxn } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { LedgerValidationError } from "@/lib/ledger";
import { voidClientReceipt } from "@/lib/dyeing/owned-stock-server";

export async function DELETE(_req: Request, { params }: { params: { id: string } }) {
  const { error, orgId, role } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "customer_stock");
  if (modErr) return modErr;
  if (!canPostInventoryTxn(role)) return bad("You don't have permission to void a receipt", 403);
  try {
    return ok(await voidClientReceipt(orgId!, params.id));
  } catch (e: any) {
    if (e instanceof LedgerValidationError) return bad(e.message);
    console.error("[customer-stock] void failed:", e);
    return bad("Failed to void the receipt", 500);
  }
}
