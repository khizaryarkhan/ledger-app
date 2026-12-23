/**
 * GET /api/customer-stock/test-limits?partyId=  → the limits saved for an exporter (none = the organisation's)
 * PUT /api/customer-stock/test-limits           → save or clear them (admin)
 */

import { requireOrg, bad } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { isAdminRole, readJson, run } from "@/lib/formulas/route-helpers";
import { savedLimits, saveLimits } from "@/lib/dyeing/testing-server";

export const fetchCache = "force-no-store";
export const revalidate = 0;

export async function GET(req: Request) {
  const { error, orgId } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "customer_stock");
  if (modErr) return modErr;
  return run("test limits", () => savedLimits(orgId!, new URL(req.url).searchParams.get("partyId") || null));
}

export async function PUT(req: Request) {
  const { error, orgId, role } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "customer_stock");
  if (modErr) return modErr;
  if (!isAdminRole(role)) return bad("Only an admin can change test limits", 403);
  const body = await readJson(req);
  return run("save test limits", () => saveLimits(orgId!, body));
}
