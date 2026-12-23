/** DELETE → take a received line out of a dye lot (only before a batch starts); its planned batches are cancelled. */

import { requireOrg, bad, canPostInventoryTxn } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { run } from "@/lib/formulas/route-helpers";
import { removeDyeLotLine } from "@/lib/dyeing/dye-lot-server";

export async function DELETE(_req: Request, { params }: { params: { id: string; lotId: string } }) {
  const { error, orgId, role } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "customer_stock");
  if (modErr) return modErr;
  if (!canPostInventoryTxn(role)) return bad("You don't have permission to change a dye lot", 403);
  return run("remove line", () => removeDyeLotLine(orgId!, params.id, params.lotId));
}
