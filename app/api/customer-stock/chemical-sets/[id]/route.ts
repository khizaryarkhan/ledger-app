/**
 * PUT    /api/customer-stock/chemical-sets/[id] → replace a standard chemical set
 * DELETE /api/customer-stock/chemical-sets/[id] → remove it. Lab dips and formulas made from it keep their amounts.
 */

import { requireOrg, bad, canPostInventoryTxn } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { readJson, run } from "@/lib/formulas/route-helpers";
import { removeSet, saveSet } from "@/lib/dyeing/chemical-sets-server";

export async function PUT(req: Request, { params }: { params: { id: string } }) {
  const { error, orgId, role, session } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "customer_stock");
  if (modErr) return modErr;
  if (!canPostInventoryTxn(role)) return bad("You don't have permission to change a chemical set", 403);
  const body = await readJson(req);
  return run("chemical set", () => saveSet(orgId!, params.id, body, session?.user?.id ?? null));
}

export async function DELETE(_req: Request, { params }: { params: { id: string } }) {
  const { error, orgId, role } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "customer_stock");
  if (modErr) return modErr;
  if (!canPostInventoryTxn(role)) return bad("You don't have permission to remove a chemical set", 403);
  return run("chemical set", () => removeSet(orgId!, params.id));
}
