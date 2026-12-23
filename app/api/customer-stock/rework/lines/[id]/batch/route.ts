/** POST { workCentreId, qty?, plannedStart?, note? } → plan a batch that reworks returned goods. */

import { requireOrg, bad, canPostInventoryTxn } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { readJson, run } from "@/lib/formulas/route-helpers";
import { planRework } from "@/lib/dyeing/rework-server";

export async function POST(req: Request, { params }: { params: { id: string } }) {
  const { error, orgId, role, session } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "customer_stock");
  if (modErr) return modErr;
  if (!canPostInventoryTxn(role)) return bad("You don't have permission to plan a batch", 403);
  const body = await readJson(req);
  return run("rework batch", () => planRework(orgId!, params.id, body, (session?.user as any)?.id ?? null));
}
