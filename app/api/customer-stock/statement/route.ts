/**
 * GET /api/customer-stock/statement?partyId=&from=YYYY-MM-DD&to=YYYY-MM-DD
 *
 * What one customer's goods did over a period, lot by lot: held at the start, received, converted (re-lot / merge), handed back, lost in
 * processing, held at the end, each row checked against what the lot actually holds. Quantity and lot numbers only; read-only.
 * Module `customer_stock` is enforced by requireOrg(). Any signed-in user of the organisation may read it, like the stock lists.
 */

import { requireOrg } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { customerStatement } from "@/lib/dyeing/statement-server";
import { letterhead } from "@/lib/dyeing/letterhead";
import { run } from "@/lib/formulas/route-helpers";

export const fetchCache = "force-no-store";
export const revalidate = 0;

export async function GET(req: Request) {
  const { error, orgId } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "customer_stock");
  if (modErr) return modErr;
  const q = new URL(req.url).searchParams;
  return run("customer statement", async () => ({
    ...await customerStatement(orgId!, q.get("partyId"), q.get("from"), q.get("to")), sender: await letterhead(orgId!),
  }));
}
