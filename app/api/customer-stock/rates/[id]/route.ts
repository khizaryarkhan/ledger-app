/**
 * PUT    /api/customer-stock/rates/[id] → change a rule (rate, basis, service, scope, minimum charge, Active / Inactive)
 * DELETE /api/customer-stock/rates/[id] → remove a rule. Invoices already made keep what they charged. Admin only.
 */

import { requireOrg, bad } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { deleteRate, updateRate } from "@/lib/dyeing/rates-server";
import { isAdminRole, readJson, run } from "@/lib/formulas/route-helpers";

export async function PUT(req: Request, { params }: { params: { id: string } }) {
  const { error, orgId, role } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "customer_stock");
  if (modErr) return modErr;
  if (!isAdminRole(role)) return bad("Service rates are set by admins.", 403);
  const body = await readJson(req);
  return run("update rate", () => updateRate(orgId!, params.id, body));
}

export async function DELETE(_req: Request, { params }: { params: { id: string } }) {
  const { error, orgId, role } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "customer_stock");
  if (modErr) return modErr;
  if (!isAdminRole(role)) return bad("Service rates are set by admins.", 403);
  return run("delete rate", () => deleteRate(orgId!, params.id));
}
