/**
 * GET  /api/production/batches/[id]/service-cost  → what the load used, the rates, the cost as it would be worked out now, and the cost frozen at finish
 * PUT  /api/production/batches/[id]/service-cost  { hours?, items: [{ kind, qty }] } → record what it used (and, on a finished load, cost it again)
 * POST /api/production/batches/[id]/service-cost  → work the cost out now and store it (a finished load). Needs inventory permission.
 *
 * Labour and overhead for the hours the machine ran, plus utilities. A costing record: nothing posts from it.
 */

import { requireOrg, bad, canPostInventoryTxn } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { costLoad, saveUsage, serviceCostFor } from "@/lib/dyeing/service-cost-server";
import { readJson, run } from "@/lib/formulas/route-helpers";

export const fetchCache = "force-no-store";
export const revalidate = 0;

export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const { error, orgId } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "manufacturing");
  if (modErr) return modErr;
  return run("batch service cost", () => serviceCostFor(orgId!, params.id));
}

export async function PUT(req: Request, { params }: { params: { id: string } }) {
  const { error, orgId, role } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "manufacturing");
  if (modErr) return modErr;
  if (!canPostInventoryTxn(role)) return bad("You don't have permission to record what a batch used", 403);
  const body = await readJson(req);
  return run("record batch usage", () => saveUsage(orgId!, params.id, body));
}

export async function POST(_req: Request, { params }: { params: { id: string } }) {
  const { error, orgId, role } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "manufacturing");
  if (modErr) return modErr;
  if (!canPostInventoryTxn(role)) return bad("You don't have permission to cost a batch", 403);
  return run("cost batch", () => costLoad(orgId!, params.id));
}
