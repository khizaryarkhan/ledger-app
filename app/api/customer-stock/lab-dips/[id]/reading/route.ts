/** PUT /api/customer-stock/lab-dips/[id]/reading { text, standard, sample } → keeps the colour reading with the dip. `text` is the QTX file(s) */

import { requireOrg, bad, canPostInventoryTxn } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { readJson, run } from "@/lib/formulas/route-helpers";
import { saveDipReading } from "@/lib/dyeing/lab-dips-server";

export async function PUT(req: Request, { params }: { params: { id: string } }) {
  const { error, orgId, role, session } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "customer_stock");
  if (modErr) return modErr;
  if (!canPostInventoryTxn(role)) return bad("You don't have permission to work on samples", 403);
  const body = await readJson(req);
  return run("colour reading", () => saveDipReading(orgId!, params.id, body, session?.user?.id ?? null));
}
