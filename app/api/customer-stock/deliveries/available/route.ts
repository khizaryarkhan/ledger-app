/**
 * GET /api/customer-stock/deliveries/available?partyId=  → what can be handed back to this customer now: each finished load split
 * over its source lots, with the quantity left, and why a share is blocked (on hold, failed a check). Read-only.
 */

import { requireOrg, bad } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { deliverableFor } from "@/lib/dyeing/delivery-server";
import { run } from "@/lib/formulas/route-helpers";

export const fetchCache = "force-no-store";
export const revalidate = 0;

export async function GET(req: Request) {
  const { error, orgId } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "customer_stock");
  if (modErr) return modErr;
  const partyId = new URL(req.url).searchParams.get("partyId");
  if (!partyId) return bad("Choose a customer.");
  return run("available to deliver", () => deliverableFor(orgId!, partyId));
}
