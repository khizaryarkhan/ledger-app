/**
 * GET  /api/customer-stock/fabric-tests/[lotId] → a received lot, its fabric tests, and why its fabric can no longer change (if so)
 * POST /api/customer-stock/fabric-tests/[lotId] { …findings, itemId, orderLineId? | offOrder? } → record a test; another fabric moves the lot to it
 */

import { requireOrg, bad, canPostInventoryTxn } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { readJson, run } from "@/lib/formulas/route-helpers";
import { logEvent } from "@/lib/audit";
import { lotTestState, testLot } from "@/lib/dyeing/samples-server";

export const fetchCache = "force-no-store";
export const revalidate = 0;

type Ctx = { params: { lotId: string } };

/** Everyone in the organisation reads; who may receive goods may also record. */
async function gate(write: boolean) {
  const { error, orgId, role, session } = await requireOrg();
  if (error) return { error, orgId: "", actor: null, name: null };
  const { error: modErr } = await requireModule(orgId!, "customer_stock");
  if (modErr) return { error: modErr, orgId: "", actor: null, name: null };
  if (write && !canPostInventoryTxn(role)) return { error: bad("You don't have permission to work on samples", 403), orgId: "", actor: null, name: null };
  return { error: null, orgId: orgId!, actor: (session?.user as { id?: string } | undefined)?.id ?? null, name: session?.user?.name ?? null };
}

export async function GET(_req: Request, { params }: Ctx) {
  const { error, orgId } = await gate(false);
  if (error) return error;
  return run("fabric tests", () => lotTestState(orgId, params.lotId));
}

export async function POST(req: Request, { params }: Ctx) {
  const { error, orgId, actor, name } = await gate(true);
  if (error) return error;
  const body = await readJson(req);
  return run("test goods", async () => {
    const done = await testLot(orgId, params.lotId, body, actor);
    if (done.changed) await logEvent({ orgId, eventType: "lot_fabric_corrected", actorId: actor, actorName: name, meta: { lotId: done.id, lotNo: done.lotNo, from: done.before, to: done.fabric } });
    return done;
  });
}
