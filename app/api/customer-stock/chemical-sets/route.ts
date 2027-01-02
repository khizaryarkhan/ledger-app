/**
 * GET  /api/customer-stock/chemical-sets → the standard chemical sets
 * POST /api/customer-stock/chemical-sets { name, process?, ratio?, limits[], lines: [{ itemId, unit, amounts[] }] } → add one
 */

import { requireOrg, bad, canPostInventoryTxn } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { readJson, run } from "@/lib/formulas/route-helpers";
import { listSets, saveSet } from "@/lib/dyeing/chemical-sets-server";

export const fetchCache = "force-no-store";
export const revalidate = 0;

export async function GET() {
  const { error, orgId } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "customer_stock");
  if (modErr) return modErr;
  return run("chemical sets", () => listSets(orgId!));
}

export async function POST(req: Request) {
  const { error, orgId, role, session } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "customer_stock");
  if (modErr) return modErr;
  if (!canPostInventoryTxn(role)) return bad("You don't have permission to add a chemical set", 403);
  const body = await readJson(req);
  return run("chemical set", () => saveSet(orgId!, null, body, session?.user?.id ?? null));
}
