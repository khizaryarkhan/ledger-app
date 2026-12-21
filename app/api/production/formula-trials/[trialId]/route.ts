/**
 * PATCH  /api/production/formula-trials/[trialId]  { decision: "Pending" | "Approved" | "Adjust" | "Rejected", decidedDate?, notes? }
 * DELETE /api/production/formula-trials/[trialId]
 * The customer's answer on a sample. Only while the formula is still a draft or on trial. Needs inventory permission.
 */

import { requireOrg, bad, canPostInventoryTxn } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { decideTrial, deleteTrial } from "@/lib/formulas/formula-server";
import { readJson, run } from "@/lib/formulas/route-helpers";

export async function PATCH(req: Request, { params }: { params: { trialId: string } }) {
  const { error, orgId, role } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "manufacturing");
  if (modErr) return modErr;
  if (!canPostInventoryTxn(role)) return bad("You don't have permission to record trials", 403);
  const body = await readJson(req);
  return run("decide", () => decideTrial(orgId!, params.trialId, body));
}

export async function DELETE(_req: Request, { params }: { params: { trialId: string } }) {
  const { error, orgId, role } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "manufacturing");
  if (modErr) return modErr;
  if (!canPostInventoryTxn(role)) return bad("You don't have permission to record trials", 403);
  return run("delete trial", () => deleteTrial(orgId!, params.trialId));
}
