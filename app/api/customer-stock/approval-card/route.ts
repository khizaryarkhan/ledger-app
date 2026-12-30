/** GET /api/customer-stock/approval-card?card= (scanned address, code or CA number) → the approval, to receive against; ?id= → what the card prints */

import { requireOrg } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { run } from "@/lib/formulas/route-helpers";
import { cardToPrint, findCard } from "@/lib/dyeing/approval-card-server";

export const fetchCache = "force-no-store";
export const revalidate = 0;

export async function GET(req: Request) {
  const { error, orgId } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "customer_stock");
  if (modErr) return modErr;
  const q = new URL(req.url).searchParams, id = q.get("id");
  return id ? run("approval card", () => cardToPrint(orgId!, id)) : run("find card", () => findCard(orgId!, q.get("card")));
}
