/**
 * GET /api/customer-stock/wip?partyId=   → goods customers own that are still held, and where each is in the work right now:
 * awaiting processing, planned, running, or finished and waiting to be handed back. Optionally for one customer. Read-only.
 */

import { requireOrg } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { goodsInProcess } from "@/lib/dyeing/statement-server";
import { run } from "@/lib/formulas/route-helpers";

export const fetchCache = "force-no-store";
export const revalidate = 0;

export async function GET(req: Request) {
  const { error, orgId } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "customer_stock");
  if (modErr) return modErr;
  return run("goods in process", () => goodsInProcess(orgId!, new URL(req.url).searchParams.get("partyId")));
}
