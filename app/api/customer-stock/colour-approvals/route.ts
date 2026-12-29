/** GET /api/customer-stock/colour-approvals → every colour approval, newest first, withdrawn ones included */

import { requireOrg, ok } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { isAdminRole } from "@/lib/formulas/route-helpers";
import { listApprovals } from "@/lib/dyeing/lab-dips-server";

export const fetchCache = "force-no-store";
export const revalidate = 0;

export async function GET() {
  const { error, orgId, role } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "customer_stock");
  if (modErr) return modErr;
  return ok({ approvals: await listApprovals(orgId!), canWithdraw: isAdminRole(role) });
}
