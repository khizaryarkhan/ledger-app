/**
 * GET  /api/customer-stock/claims?partyId=&status=   → loss claims, with whether each is credited and whether later loads changed the lot's loss
 * GET  /api/customer-stock/claims?candidates=1       → customer lots whose loss is above tolerance and that have no live claim yet
 * POST /api/customer-stock/claims  { lotId, note? }  → raise a claim for the loss above tolerance on one customer lot
 *
 * A claim is a record, not a posting: nothing is posted until an admin issues the credit note. Raising one is a money decision, so it
 * is admin only. Module `customer_stock` is enforced by requireOrg().
 */

import { requireOrg, bad } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { claimCandidates, listClaims, raiseClaim } from "@/lib/dyeing/claims-server";
import { isAdminRole, readJson, run } from "@/lib/formulas/route-helpers";

export const fetchCache = "force-no-store";
export const revalidate = 0;

export async function GET(req: Request) {
  const { error, orgId } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "customer_stock");
  if (modErr) return modErr;
  const q = new URL(req.url).searchParams;
  if (q.get("candidates")) return run("claim candidates", () => claimCandidates(orgId!, q.get("partyId")));
  return run("list claims", () => listClaims(orgId!, { partyId: q.get("partyId"), status: q.get("status") }));
}

export async function POST(req: Request) {
  const { error, orgId, role, session } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "customer_stock");
  if (modErr) return modErr;
  if (!isAdminRole(role)) return bad("Claims are raised by admins.", 403);
  const body = await readJson(req);
  return run("raise claim", () => raiseClaim(orgId!, body, (session?.user as any)?.id ?? null));
}
