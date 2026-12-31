/** GET /api/customer-stock/samples/start?partyId= → what the sample form starts from: the customer's last choices, earlier samples, buyers and test limits */

import { requireOrg } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { run } from "@/lib/formulas/route-helpers";
import { sampleStart } from "@/lib/dyeing/samples-server";

export const fetchCache = "force-no-store";
export const revalidate = 0;

export async function GET(req: Request) {
  const { error, orgId } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "customer_stock");
  if (modErr) return modErr;
  return run("sample form", () => sampleStart(orgId!, new URL(req.url).searchParams.get("partyId")));
}
