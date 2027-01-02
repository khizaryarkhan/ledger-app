/** PUT /api/customer-stock/lab-strengths { itemId, pct } → the strength one dye's lab bottle is made up at: a %, 0 = weighed dry, null = the usual 1%. */

import { requireOrg, bad, canPostInventoryTxn } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { readJson, run } from "@/lib/formulas/route-helpers";
import { saveStrength } from "@/lib/dyeing/chemical-sets-server";

export async function PUT(req: Request) {
  const { error, orgId, role } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "customer_stock");
  if (modErr) return modErr;
  if (!canPostInventoryTxn(role)) return bad("You don't have permission to change a solution strength", 403);
  const body = await readJson(req);
  return run("lab strength", () => saveStrength(orgId!, body?.itemId, body?.pct));
}
