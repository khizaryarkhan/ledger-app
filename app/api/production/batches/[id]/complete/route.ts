/**
 * POST /api/production/batches/[id]/complete  { inQty, outQty, operator?, note? }
 * Finish a RUNNING load with the quantity that actually went in and came out. The answer carries the loss per source lot against
 * the customer's tolerance (`abnormal` lists any lot over it): a warning, never a refusal. Needs inventory permission.
 */

import { requireOrg, bad, canPostInventoryTxn } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { completeLoad } from "@/lib/dyeing/tracking-server";
import { readJson, run } from "@/lib/formulas/route-helpers";

export async function POST(req: Request, { params }: { params: { id: string } }) {
  const { error, orgId, role } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "manufacturing");
  if (modErr) return modErr;
  if (!canPostInventoryTxn(role)) return bad("You don't have permission to finish loads", 403);
  const body = await readJson(req);
  return run("complete load", () => completeLoad(orgId!, params.id, body));
}
