/** GET /api/customer-stock/rework/search?partyId=&q= → the exporter's lots by lot number, with what was delivered. */

import { requireOrg } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { run } from "@/lib/formulas/route-helpers";
import { searchReturnable } from "@/lib/dyeing/rework-server";

export const fetchCache = "force-no-store";
export const revalidate = 0;

export async function GET(req: Request) {
  const { error, orgId } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "customer_stock");
  if (modErr) return modErr;
  const q = new URL(req.url).searchParams;
  return run("returnable lots", () => searchReturnable(orgId!, q.get("partyId"), q.get("q")));
}
