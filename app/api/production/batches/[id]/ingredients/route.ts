/**
 * GET  /api/production/batches/[id]/ingredients  → what the load's formula uses, whether it has been used up, cost, and what stands in the way
 * POST /api/production/batches/[id]/ingredients  → use the dyes and chemicals up now (stock out at lot cost, cost booked). Needs inventory permission.
 *
 * A finished load tries this by itself; this is the retry when stock was short at the time, and the way to see the result.
 */

import { requireOrg, bad, canPostInventoryTxn, canWorkFloor } from "@/lib/api";
import { FLOOR_ROLE } from "@/lib/floor";
import { requireModule } from "@/lib/modules-server";
import { consumeLoadIngredients, ingredientsFor, saveWeighing } from "@/lib/accounting/load-ingredients";
import { holds } from "@/lib/dyeing/job-duties";
import { readJson, run } from "@/lib/formulas/route-helpers";

export const fetchCache = "force-no-store";
export const revalidate = 0;

export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const { error, orgId, role, job } = await requireOrg({ allowFloor: true });
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "manufacturing");
  if (modErr) return modErr;
  return run("batch ingredients", async () => {
    const state = await ingredientsFor(orgId!, params.id);
    return role === FLOOR_ROLE || !holds(job, "bill") ? { ...state, cost: null, docNumber: null } : state;
  });
}

/** PUT { lines: [{ itemId, picks: [{ lotId, qty }] }] } records what was actually weighed, lot by lot. An empty list clears it. */
export async function PUT(req: Request, { params }: { params: { id: string } }) {
  const { error, orgId, role } = await requireOrg({ allowFloor: true });
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "manufacturing");
  if (modErr) return modErr;
  if (!canWorkFloor(role)) return bad("You don't have permission to record what was weighed", 403);
  const body = await readJson(req);
  return run("record weighing", () => saveWeighing(orgId!, params.id, body.lines ?? []));
}

export async function POST(_req: Request, { params }: { params: { id: string } }) {
  const { error, orgId, role, session, job } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "manufacturing");
  if (modErr) return modErr;
  if (!canPostInventoryTxn(role)) return bad("You don't have permission to use up a batch's ingredients", 403);
  return run("use up ingredients", async () => {
    const used = await consumeLoadIngredients(orgId!, params.id, (session?.user as any)?.id ?? null);
    return holds(job, "bill") ? used : { ...used, cost: null, docNumber: null };
  });
}
