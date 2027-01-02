/** PUT /api/customer-stock/samples/[id]/reading { text, reading } → keeps the reading of the colour asked for. `text` is the QTX file. { remove: true } takes a wrong one away */

import { requireOrg, bad, canPostInventoryTxn } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { readJson, run } from "@/lib/formulas/route-helpers";
import { saveSwatchReading } from "@/lib/dyeing/samples-server";

export async function PUT(req: Request, { params }: { params: { id: string } }) {
  const { error, orgId, role, session } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "customer_stock");
  if (modErr) return modErr;
  if (!canPostInventoryTxn(role)) return bad("You don't have permission to work on samples", 403);
  const body = await readJson(req);
  return run("swatch reading", () => saveSwatchReading(orgId!, params.id, body, session?.user?.id ?? null));
}
