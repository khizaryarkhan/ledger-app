/**
 * POST /api/production/batches/[id]/complete  { inQty, outQty, operator?, note? }
 * Finish a RUNNING load with the quantity that actually went in and came out. The answer carries the loss per source lot against
 * the customer's tolerance (`abnormal` lists any lot over it): a warning, never a refusal. Needs inventory permission.
 */

import { requireOrg, bad, canWorkFloor } from "@/lib/api";
import { FLOOR_ROLE } from "@/lib/floor";
import { requireModule } from "@/lib/modules-server";
import { completeLoad } from "@/lib/dyeing/tracking-server";
import { isDyeLotBatch } from "@/lib/dyeing/dye-lot-links";
import { consumeOnFinish } from "@/lib/accounting/load-ingredients";
import { costOnFinish } from "@/lib/dyeing/service-cost-server";
import { LedgerValidationError } from "@/lib/ledger";
import { readJson, run } from "@/lib/formulas/route-helpers";

export async function POST(req: Request, { params }: { params: { id: string } }) {
  const { error, orgId, role, session } = await requireOrg({ allowFloor: true });
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "manufacturing");
  if (modErr) return modErr;
  if (!canWorkFloor(role)) return bad("You don't have permission to finish batches", 403);
  const body = await readJson(req);
  return run("complete batch", async () => {
    if (await isDyeLotBatch(orgId!, params.id)) throw new LedgerValidationError("This batch belongs to a dye lot: drain it and record its route steps.");
    const done = await completeLoad(orgId!, params.id, body);
    // A load with a formula uses its dyes and chemicals up now. It never fails the finish: the answer says whether it worked.
    const ingredients = await consumeOnFinish(orgId!, params.id, (session?.user as any)?.id ?? null);
    // The cost of running it (machine hours and utilities). Also never fails the finish.
    const serviceCost = await costOnFinish(orgId!, params.id);
    // A floor login sees whether it worked, never what it cost.
    if (role === FLOOR_ROLE) return { ...done, ingredients: ingredients ? { posted: ingredients.posted, reason: (ingredients as { reason?: string }).reason } : null, serviceCost: null };
    return { ...done, ingredients, serviceCost };
  });
}
