/**
 * GET  /api/production/batches/[id]/ingredients  → what the load's formula uses, whether it has been used up, cost, and what stands in the way
 * POST /api/production/batches/[id]/ingredients  → use the dyes and chemicals up now (stock out at lot cost, cost booked). Needs inventory permission.
 *
 * A finished load tries this by itself; this is the retry when stock was short at the time, and the way to see the result.
 */

import { requireOrg, ok, bad, canPostInventoryTxn } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { consumeLoadIngredients, ingredientsFor } from "@/lib/accounting/load-ingredients";
import { run } from "@/lib/formulas/route-helpers";

export const fetchCache = "force-no-store";
export const revalidate = 0;

export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const { error, orgId } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "manufacturing");
  if (modErr) return modErr;
  return run("load ingredients", () => ingredientsFor(orgId!, params.id));
}

export async function POST(_req: Request, { params }: { params: { id: string } }) {
  const { error, orgId, role, session } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "manufacturing");
  if (modErr) return modErr;
  if (!canPostInventoryTxn(role)) return bad("You don't have permission to use up a load's ingredients", 403);
  return run("use up ingredients", () => consumeLoadIngredients(orgId!, params.id, (session?.user as any)?.id ?? null));
}
