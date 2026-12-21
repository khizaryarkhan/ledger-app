/**
 * GET /api/production/utility-rates                          → every utility kind with its rate per unit (rate null = not set)
 * PUT /api/production/utility-rates  { kind, unit?, rate|null } → set one; a null rate removes it. Admin only.
 *
 * What a unit of power, steam, water or effluent costs. Used to cost what a load used; nothing posts from it.
 */

import { requireOrg, bad } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { listUtilityRates, setUtilityRate } from "@/lib/dyeing/service-cost-server";
import { isAdminRole, readJson, run } from "@/lib/formulas/route-helpers";

export const fetchCache = "force-no-store";
export const revalidate = 0;

export async function GET() {
  const { error, orgId } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "manufacturing");
  if (modErr) return modErr;
  return run("list utility rates", () => listUtilityRates(orgId!));
}

export async function PUT(req: Request) {
  const { error, orgId, role } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "manufacturing");
  if (modErr) return modErr;
  if (!isAdminRole(role)) return bad("Utility rates are set by admins.", 403);
  const b = await readJson(req);
  const rate = b?.rate === null || b?.rate === undefined || b?.rate === "" ? null : Number(b.rate);
  return run("set utility rate", () => setUtilityRate(orgId!, b?.kind, b?.unit, rate));
}
