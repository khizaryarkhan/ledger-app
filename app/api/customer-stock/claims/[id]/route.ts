/**
 * PATCH /api/customer-stock/claims/[id]  { status?: "Open" | "Agreed" | "Waived" | "Withdrawn", amount?, note? }
 *
 * Agree an amount with the customer (status Agreed needs one), waive the claim (the customer accepts the loss), reopen it or withdraw it.
 * A claim that has a credit note is frozen: delete the credit note first. Nothing here posts. Admin only.
 */

import { requireOrg, bad } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { setClaimStatus, updateClaim } from "@/lib/dyeing/claims-server";
import { isAdminRole, readJson, run } from "@/lib/formulas/route-helpers";

export async function PATCH(req: Request, { params }: { params: { id: string } }) {
  const { error, orgId, role } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "customer_stock");
  if (modErr) return modErr;
  if (!isAdminRole(role)) return bad("Claims are decided by admins.", 403);
  const body = await readJson(req);
  return run("update claim", async () => {
    if (body?.status !== undefined) {
      const r = await setClaimStatus(orgId!, params.id, body.status, { amount: body.amount });
      if (body.note !== undefined && body.status !== "Withdrawn") await updateClaim(orgId!, params.id, { note: body.note });
      return r;
    }
    return updateClaim(orgId!, params.id, { amount: body?.amount, note: body?.note });
  });
}
