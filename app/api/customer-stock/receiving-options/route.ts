/** GET /api/customer-stock/receiving-options?partyId= → shades, dye lots, limits and the exporter's wastage basis. */

import { requireOrg } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { run } from "@/lib/formulas/route-helpers";
import { receivingOptions } from "@/lib/dyeing/receiving-server";

export const fetchCache = "force-no-store";
export const revalidate = 0;

export async function GET(req: Request) {
  const { error, orgId } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "customer_stock");
  if (modErr) return modErr;
  return run("receiving options", () => receivingOptions(orgId!, new URL(req.url).searchParams.get("partyId")));
}
