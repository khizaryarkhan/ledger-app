/** PATCH /api/customer-stock/shades/[id] { colour?, depth?, lightSource?, lightSource2?, fluorescent?, pantoneSuffix?, qtx? } → correct a colour. Its name never changes. */

import { requireOrg, bad, canPostInventoryTxn } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { readJson, run } from "@/lib/formulas/route-helpers";
import { updateShade } from "@/lib/dyeing/shades-server";

export async function PATCH(req: Request, { params }: { params: { id: string } }) {
  const { error, orgId, role, session } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "customer_stock");
  if (modErr) return modErr;
  if (!canPostInventoryTxn(role)) return bad("You don't have permission to change a colour", 403);
  const body = await readJson(req);
  return run("shade", () => updateShade(orgId!, params.id, body, session?.user?.id ?? null));
}
