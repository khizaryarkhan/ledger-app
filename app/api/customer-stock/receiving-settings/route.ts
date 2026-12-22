/**
 * PUT /api/customer-stock/receiving-settings → weight difference limit, per-process limits, an exporter's wastage basis.
 * Admins only: these decide when receiving asks for a reason and what the reachability check says.
 */

import { requireOrg, bad } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { readJson, run, isAdminRole } from "@/lib/formulas/route-helpers";
import { saveReceivingSettings } from "@/lib/dyeing/receiving-server";

export async function PUT(req: Request) {
  const { error, orgId, role } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "customer_stock");
  if (modErr) return modErr;
  if (!isAdminRole(role)) return bad("Receiving settings are set by admins.", 403);
  const body = await readJson(req);
  return run("receiving settings", () => saveReceivingSettings(orgId!, body));
}
