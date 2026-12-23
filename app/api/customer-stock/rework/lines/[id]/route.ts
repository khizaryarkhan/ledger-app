/** PATCH { fault, charge } → whose fault a return is, and whether to charge it (admin; stored only). */

import { requireOrg, bad, canPostInventoryTxn } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { isAdminRole, readJson, run } from "@/lib/formulas/route-helpers";
import { setFault } from "@/lib/dyeing/rework-server";

export async function PATCH(req: Request, { params }: { params: { id: string } }) {
  const { error, orgId, role } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "customer_stock");
  if (modErr) return modErr;
  if (!isAdminRole(role)) return bad("Only an administrator can change fault and charge", 403);
  const body = await readJson(req);
  return run("rework fault", () => setFault(orgId!, params.id, body));
}
