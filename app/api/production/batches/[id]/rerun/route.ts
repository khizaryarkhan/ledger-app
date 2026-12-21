/**
 * POST /api/production/batches/[id]/rerun  { reason: "off_target" | "uneven" | "damaged" | "other", qty?, workCentreId?, plannedStart?, note? }
 * Plan a new load that runs a FINISHED load's output again, linked to it with a reason. It does not hold the source lots a second
 * time (the original already does). Needs inventory permission, like planning a load.
 */

import { requireOrg, bad, canPostInventoryTxn } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { createRerun } from "@/lib/dyeing/tracking-server";
import { readJson, run } from "@/lib/formulas/route-helpers";

export async function POST(req: Request, { params }: { params: { id: string } }) {
  const { error, orgId, role, session } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "manufacturing");
  if (modErr) return modErr;
  if (!canPostInventoryTxn(role)) return bad("You don't have permission to plan batches", 403);
  const body = await readJson(req);
  return run("rerun", () => createRerun(orgId!, { ...body, fromId: params.id }, (session?.user as any)?.id ?? null));
}
