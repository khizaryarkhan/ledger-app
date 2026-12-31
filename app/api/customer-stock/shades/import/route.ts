/** POST /api/customer-stock/shades/import { partyId, text, commit? } → preview rows pasted from a spreadsheet, or save them. */

import { requireOrg, bad, canPostInventoryTxn } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { readJson, run } from "@/lib/formulas/route-helpers";
import { importShades } from "@/lib/dyeing/shades-server";

export async function POST(req: Request) {
  const { error, orgId, role, session } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "customer_stock");
  if (modErr) return modErr;
  if (!canPostInventoryTxn(role)) return bad("You don't have permission to add colours", 403);
  const body = await readJson(req);
  return run("colour import", () => importShades(orgId!, body, (session?.user as any)?.id ?? null));
}
