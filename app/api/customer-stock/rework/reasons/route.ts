/** GET the reasons goods come back; POST { name } adds one (admin). */

import { requireOrg, bad, canPostInventoryTxn } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { isAdminRole, readJson, run } from "@/lib/formulas/route-helpers";
import { addReworkReason, listReworkReasons } from "@/lib/dyeing/rework-server";

export const fetchCache = "force-no-store";
export const revalidate = 0;

export async function GET() {
  const { error, orgId } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "customer_stock");
  if (modErr) return modErr;
  return run("rework reasons", async () => ({ reasons: await listReworkReasons(orgId!) }));
}

export async function POST(req: Request) {
  const { error, orgId, role } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "customer_stock");
  if (modErr) return modErr;
  if (!isAdminRole(role)) return bad("Only an administrator can add a reason", 403);
  const body = await readJson(req);
  return run("rework reason", () => addReworkReason(orgId!, body?.name));
}
