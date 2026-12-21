/**
 * DELETE /api/production/load-checks/[checkId] → remove a check recorded by mistake. Needs inventory permission.
 * (To correct a result, record a new one for the same check name: the latest counts.)
 */

import { requireOrg, bad, canPostInventoryTxn } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { deleteCheck } from "@/lib/dyeing/tracking-server";
import { run } from "@/lib/formulas/route-helpers";

export async function DELETE(_req: Request, { params }: { params: { checkId: string } }) {
  const { error, orgId, role } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "manufacturing");
  if (modErr) return modErr;
  if (!canPostInventoryTxn(role)) return bad("You don't have permission to record checks", 403);
  return run("delete check", () => deleteCheck(orgId!, params.checkId));
}
