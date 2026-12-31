/**
 * POST   /api/customer-stock/windows/[partyId] { fresh? } → open the window, or give it its full time again, and get its address. fresh: a new address, the old one stops
 * DELETE /api/customer-stock/windows/[partyId]            → switch it off; the address stops working at once
 */

import { requireOrg, bad, canPostInventoryTxn } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { logEvent } from "@/lib/audit";
import { readJson, run } from "@/lib/formulas/route-helpers";
import { closeWindow, openWindow } from "@/lib/dyeing/customer-window-server";

type Ctx = { params: { partyId: string } };

async function gate() {
  const { error, orgId, role, session } = await requireOrg();
  if (error) return { error, orgId: "", actor: null, name: null };
  const { error: modErr } = await requireModule(orgId!, "customer_stock");
  if (modErr) return { error: modErr, orgId: "", actor: null, name: null };
  if (!canPostInventoryTxn(role)) return { error: bad("You don't have permission to share a customer window", 403), orgId: "", actor: null, name: null };
  return { error: null, orgId: orgId!, actor: (session?.user as { id?: string } | undefined)?.id ?? null, name: session?.user?.name ?? null };
}

export async function POST(req: Request, { params }: Ctx) {
  const { error, orgId, actor, name } = await gate();
  if (error) return error;
  const fresh = (await readJson(req)).fresh === true;
  return run("open customer window", async () => {
    const state = await openWindow(orgId, params.partyId, fresh, actor);
    logEvent({ orgId, eventType: "customer_window_shared", customerId: params.partyId, actorId: actor, actorName: name, meta: { fresh } }).catch(e => console.error("[audit] window shared:", e));
    return state;
  });
}

export async function DELETE(_req: Request, { params }: Ctx) {
  const { error, orgId, actor, name } = await gate();
  if (error) return error;
  return run("close customer window", async () => {
    const state = await closeWindow(orgId, params.partyId);
    logEvent({ orgId, eventType: "customer_window_stopped", customerId: params.partyId, actorId: actor, actorName: name }).catch(e => console.error("[audit] window stopped:", e));
    return state;
  });
}
