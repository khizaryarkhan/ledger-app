/**
 * POST /api/production/formulas/[id]/trials  { sampleRef?, sentDate?, notes? }
 * Records a sample sent to the customer. A draft formula becomes "Trial". Needs inventory permission.
 */

import { requireOrg, bad, canPostInventoryTxn } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { addTrial } from "@/lib/formulas/formula-server";
import { readJson, run } from "@/lib/formulas/route-helpers";

export async function POST(req: Request, { params }: { params: { id: string } }) {
  const { error, orgId, role, session } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "manufacturing");
  if (modErr) return modErr;
  if (!canPostInventoryTxn(role)) return bad("You don't have permission to record trials", 403);
  const body = await readJson(req);
  return run("trial", () => addTrial(orgId!, params.id, body, (session?.user as any)?.id ?? null));
}
