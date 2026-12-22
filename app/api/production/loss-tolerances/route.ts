/**
 * GET /api/production/loss-tolerances                       → the organisation default and each customer's tolerance (% of the quantity put in)
 * PUT /api/production/loss-tolerances  { partyId|null, pct|null } → set one (null partyId = the default); a null pct removes it
 * A loss above the tolerance is reported as abnormal, never refused. With no tolerance a loss is only reported. Admin only.
 */

import { requireOrg, bad } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { listTolerances, setTolerance } from "@/lib/dyeing/tracking-server";
import { isAdminRole, readJson, run } from "@/lib/formulas/route-helpers";

export async function GET() {
  const { error, orgId } = await requireOrg({ allowFloor: true });
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "manufacturing");
  if (modErr) return modErr;
  return run("list tolerances", () => listTolerances(orgId!));
}

export async function PUT(req: Request) {
  const { error, orgId, role } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "manufacturing");
  if (modErr) return modErr;
  if (!isAdminRole(role)) return bad("Loss tolerances are set by admins.", 403);
  const b = await readJson(req);
  const pct = b?.pct === null || b?.pct === undefined || b?.pct === "" ? null : Number(b.pct);
  return run("set tolerance", () => setTolerance(orgId!, b?.partyId ? String(b.partyId) : null, pct));
}
