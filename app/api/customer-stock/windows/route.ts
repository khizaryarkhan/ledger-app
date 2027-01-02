/** GET /api/customer-stock/windows?partyId= → whether a customer has a window, when it ends and when it was last opened.
 * &mail=1 also says whether this organisation has a mailbox to write from. Never its address: only opening it (a POST, which a view-only or signed-in-as login cannot do) gives that. */

import { requireOrg, bad, canPostInventoryTxn } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { run } from "@/lib/formulas/route-helpers";
import { hasEmailTransport } from "@/lib/mailer";
import { windowState } from "@/lib/dyeing/customer-window-server";

export const fetchCache = "force-no-store";
export const revalidate = 0;

export async function GET(req: Request) {
  const { error, orgId, role } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "customer_stock");
  if (modErr) return modErr;
  if (!canPostInventoryTxn(role)) return bad("You don't have permission to share a customer window", 403);
  const q = new URL(req.url).searchParams;
  return run("customer window", async () => ({ ...await windowState(orgId!, q.get("partyId")), ...(q.get("mail") === "1" ? { canEmail: await hasEmailTransport(orgId!) } : {}) }));
}
