/**
 * PATCH /api/production/batches/[id]  → { status: "Running" | "Done" | "Cancelled" }
 *
 * Planned -> Running -> Done, or cancel (which frees the lots' quantity for other loads). A finished load is final.
 */

import { requireOrg, ok, bad, canPostInventoryTxn } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { LedgerValidationError } from "@/lib/ledger";
import { setLoadStatus } from "@/lib/dyeing/batches-server";

export async function PATCH(req: Request, { params }: { params: { id: string } }) {
  const { error, orgId, role } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "manufacturing");
  if (modErr) return modErr;
  if (!canPostInventoryTxn(role)) return bad("You don't have permission to change loads", 403);
  const body = await req.json().catch(() => ({}));
  const to = String(body?.status ?? "");
  if (!["Running", "Done", "Cancelled"].includes(to)) return bad("Choose Running, Done or Cancelled.");
  try {
    return ok(await setLoadStatus(orgId!, params.id, to));
  } catch (e: any) {
    if (e instanceof LedgerValidationError) return bad(e.message);
    console.error("[loads] status failed:", e);
    return bad("Failed to update the load", 500);
  }
}
