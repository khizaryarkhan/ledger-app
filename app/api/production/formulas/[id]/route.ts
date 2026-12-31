/**
 * GET    /api/production/formulas/[id]  → the formula with its ingredients, trials and every version of its code
 * PUT    /api/production/formulas/[id]  → replace a draft / trial formula's header and ingredients (admin)
 * DELETE /api/production/formulas/[id]  → delete a draft nobody has used (admin)
 */

import { requireOrg, bad } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { deleteFormula, getFormula, updateFormula } from "@/lib/formulas/formula-server";
import { isAdminRole, readJson, run } from "@/lib/formulas/route-helpers";

export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const { error, orgId } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "manufacturing");
  if (modErr) return modErr;
  return run("get", () => getFormula(orgId!, params.id));
}

export async function PUT(req: Request, { params }: { params: { id: string } }) {
  const { error, orgId, role, job } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "manufacturing");
  if (modErr) return modErr;
  if (!isAdminRole(role) && !job?.includes("lab")) return bad("Formulas are managed by the lab and admins.", 403);
  const body = await readJson(req);
  return run("update", () => updateFormula(orgId!, params.id, body));
}

export async function DELETE(_req: Request, { params }: { params: { id: string } }) {
  const { error, orgId, role, job } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "manufacturing");
  if (modErr) return modErr;
  if (!isAdminRole(role) && !job?.includes("lab")) return bad("Formulas are managed by the lab and admins.", 403);
  return run("delete", () => deleteFormula(orgId!, params.id));
}
