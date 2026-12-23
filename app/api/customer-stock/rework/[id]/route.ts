/** DELETE /api/customer-stock/rework/[id] → void a return while nothing has been done with the goods. */

import { requireOrg, bad, canPostInventoryTxn } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { run } from "@/lib/formulas/route-helpers";
import { voidReturn } from "@/lib/dyeing/rework-server";

export async function DELETE(_req: Request, { params }: { params: { id: string } }) {
  const { error, orgId, role } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "customer_stock");
  if (modErr) return modErr;
  if (!canPostInventoryTxn(role)) return bad("You don't have permission to void a return", 403);
  return run("void rework return", () => voidReturn(orgId!, params.id));
}
