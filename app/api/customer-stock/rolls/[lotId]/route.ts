/**
 * GET /api/customer-stock/rolls/[lotId]  → the lot's roll list and what is free
 * PUT /api/customer-stock/rolls/[lotId]  → replace the rolls not yet in a batch { rolls: "24.6 25.1 …", reason? }
 *      A reason lets a list that does not add up correct the received weight (old figure kept).
 *
 * A breakdown of quantity only: no stock moves and nothing posts. Module gating is by the /api/customer-stock prefix.
 */

import { requireOrg, ok, bad, canPostInventoryTxn } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { LedgerValidationError } from "@/lib/ledger";
import { lotRollState, setLotRolls } from "@/lib/dyeing/rolls-server";

export const fetchCache = "force-no-store";
export const revalidate = 0;

export async function GET(_req: Request, { params }: { params: { lotId: string } }) {
  const { error, orgId } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "customer_stock");
  if (modErr) return modErr;
  try {
    return ok(await lotRollState(orgId!, params.lotId));
  } catch (e: any) {
    if (e instanceof LedgerValidationError) return bad(e.message);
    console.error("[rolls] load failed:", e);
    return bad("Failed to load the rolls", 500);
  }
}

export async function PUT(req: Request, { params }: { params: { lotId: string } }) {
  const { error, orgId, role, session } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "customer_stock");
  if (modErr) return modErr;
  if (!canPostInventoryTxn(role)) return bad("You don't have permission to change a roll list", 403);
  const body = (await req.json().catch(() => ({}))) as { rolls?: unknown; reason?: unknown };
  if (typeof body.rolls !== "string" || body.rolls.length > 60000) return bad("Send the roll weights as text.");
  try {
    return ok(await setLotRolls(orgId!, params.lotId, body.rolls,
      { reason: typeof body.reason === "string" ? body.reason : null, actorId: (session?.user as any)?.id ?? null }));
  } catch (e: any) {
    if (e instanceof LedgerValidationError) return bad(e.message);
    console.error("[rolls] save failed:", e);
    return bad("Failed to save the rolls", 500);
  }
}
