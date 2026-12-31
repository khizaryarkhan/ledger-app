/** GET /api/customer-stock/windows?partyId= → whether a customer has a window, when it ends and when it was last opened.
 * Never its address: only opening it (a POST, which a view-only or signed-in-as login cannot do) gives that. */

import { requireOrg, bad, canPostInventoryTxn } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { run } from "@/lib/formulas/route-helpers";
import { windowState } from "@/lib/dyeing/customer-window-server";

export const fetchCache = "force-no-store";
export const revalidate = 0;

export async function GET(req: Request) {
  const { error, orgId, role } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "customer_stock");
  if (modErr) return modErr;
  if (!canPostInventoryTxn(role)) return bad("You don't have permission to share a customer window", 403);
  return run("customer window", () => windowState(orgId!, new URL(req.url).searchParams.get("partyId")));
}
