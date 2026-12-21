/**
 * POST   /api/production/batches/[id]/formula  { formulaId } → put an APPROVED formula on a planned load, freezing its quantities
 * DELETE /api/production/batches/[id]/formula                → take the formula off a load that has not started
 * Needs inventory permission, like planning a load.
 */

import { requireOrg, bad, canPostInventoryTxn } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { attachFormula, detachFormula } from "@/lib/formulas/formula-server";
import { readJson, run } from "@/lib/formulas/route-helpers";

export async function POST(req: Request, { params }: { params: { id: string } }) {
  const { error, orgId, role } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "manufacturing");
  if (modErr) return modErr;
  if (!canPostInventoryTxn(role)) return bad("You don't have permission to change batches", 403);
  const body = await readJson(req);
  return run("attach", () => attachFormula(orgId!, params.id, String(body?.formulaId ?? "")));
}

export async function DELETE(_req: Request, { params }: { params: { id: string } }) {
  const { error, orgId, role } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "manufacturing");
  if (modErr) return modErr;
  if (!canPostInventoryTxn(role)) return bad("You don't have permission to change batches", 403);
  return run("detach", () => detachFormula(orgId!, params.id));
}
