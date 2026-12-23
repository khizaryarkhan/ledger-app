/**
 * GET  /api/production/schedule?from=&days=&tz=                  → machines, their load per day, batches and stoppages
 * GET  /api/production/schedule?push=<machineId>&from=&tz=       → what pushing that machine's plan would move (writes nothing)
 * POST /api/production/schedule  { moves: [{ id, day, workCentreId? }] } → move planned batches
 */

import { requireOrg, ok, bad, canPostInventoryTxn } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { LedgerValidationError } from "@/lib/ledger";
import { moveBatches, orderDay, pushPreview, scheduleBoard } from "@/lib/dyeing/schedule-server";
import { run } from "@/lib/formulas/route-helpers";

export const fetchCache = "force-no-store";
export const revalidate = 0;

export async function GET(req: Request) {
  const { error, orgId } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "manufacturing");
  if (modErr) return modErr;
  const q = new URL(req.url).searchParams;
  const push = q.get("push");
  return run<unknown>("batch schedule", () => push
    ? pushPreview(orgId!, push, q.get("from"), q.get("tz"))
    : scheduleBoard(orgId!, q.get("from"), q.get("days"), q.get("tz")));
}

export async function POST(req: Request) {
  const { error, orgId, role } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "manufacturing");
  if (modErr) return modErr;
  if (!canPostInventoryTxn(role)) return bad("You don't have permission to plan batches", 403);
  const body = await req.json().catch(() => ({}));
  try {
    if (body?.order) return ok(await orderDay(orgId!, body.order.workCentreId, body.order.day));
    return ok(await moveBatches(orgId!, body?.moves));
  }
  catch (e: any) {
    if (e instanceof LedgerValidationError) return bad(e.message);
    console.error("[schedule] move failed:", e);
    return bad("Failed to move the batch", 500);
  }
}
