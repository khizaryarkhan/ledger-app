/** PUT /api/customer-stock/lots/[lotId]/dye-lot { dyeLotNo, shadeId? } → pick, create, change or clear a lot's dye lot. */

import { requireOrg, bad, canPostInventoryTxn } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { readJson, run } from "@/lib/formulas/route-helpers";
import { setLotDyeLot } from "@/lib/dyeing/receiving-server";

export async function PUT(req: Request, { params }: { params: { lotId: string } }) {
  const { error, orgId, role, session } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "customer_stock");
  if (modErr) return modErr;
  if (!canPostInventoryTxn(role)) return bad("You don't have permission to change a dye lot", 403);
  const body = await readJson(req);
  return run("dye lot", () => setLotDyeLot(orgId!, params.lotId, body, (session?.user as any)?.id ?? null));
}
