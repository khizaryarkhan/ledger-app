/** GET /api/customer-stock/lab-dips?partyId=&shadeId= → lab dips the customer has not answered, that a yes for this shade may be about */

import { requireOrg, ok } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { openDips } from "@/lib/dyeing/lab-dips-server";

export const fetchCache = "force-no-store";
export const revalidate = 0;

export async function GET(req: Request) {
  const { error, orgId } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "customer_stock");
  if (modErr) return modErr;
  const q = new URL(req.url).searchParams;
  return ok({ dips: await openDips(orgId!, q.get("partyId"), q.get("shadeId")) });
}
