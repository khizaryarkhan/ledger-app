/**
 * PATCH /api/production/batches/[id]  → { status: "Running" | "Done" | "Cancelled" }
 *
 * Planned -> Running -> Done, or cancel (which frees the lots' quantity for other loads). A finished load is final.
 */

import { requireOrg, ok, bad, canWorkFloor } from "@/lib/api";
import { refusal } from "@/lib/dyeing/job-duties";
import { FLOOR_ROLE } from "@/lib/floor";
import { requireModule } from "@/lib/modules-server";
import { LedgerValidationError } from "@/lib/ledger";
import { setLoadStatus } from "@/lib/dyeing/batches-server";
import { assertCanStart } from "@/lib/dyeing/preflight-server";
import { isAdminRole } from "@/lib/formulas/route-helpers";
import { loadDetail } from "@/lib/dyeing/tracking-server";

/** GET → one load in full: figures, checks and derived quality, loss per source lot, re-runs. Read-only. */
export const fetchCache = "force-no-store";
export const revalidate = 0;

export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const { error, orgId } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "manufacturing");
  if (modErr) return modErr;
  try { return ok(await loadDetail(orgId!, params.id)); }
  catch (e: any) {
    if (e instanceof LedgerValidationError) return bad(e.message, 404);
    console.error("[batches] detail failed:", e);
    return bad("Failed to load this batch", 500);
  }
}

export async function PATCH(req: Request, { params }: { params: { id: string } }) {
  const { error, orgId, role, job } = await requireOrg({ allowFloor: true });
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "manufacturing");
  if (modErr) return modErr;
  if (!canWorkFloor(role)) return bad("You don't have permission to change batches", 403);
  const body = await req.json().catch(() => ({}));
  const to = String(body?.status ?? "");
  // The floor starts batches; cancelling one stays with the planner.
  if (role === FLOOR_ROLE && to !== "Running") return bad("A floor login can only start a batch.", 403);
  const notTheirs = refusal(job, to === "Cancelled" ? "plan" : "start");
  if (notTheirs) return bad(notTheirs, 403);
  // A load is finished with what actually went in and came out (POST .../complete), never by a bare status change.
  if (to === "Done") return bad("Finish a batch with the quantities that went in and came out (Finish on Machine batches).");
  if (!["Running", "Cancelled"].includes(to)) return bad("Choose Running or Cancelled.");
  try {
    // Every start goes through the pre-flight checks, whichever screen pressed it.
    if (to === "Running") await assertCanStart(orgId!, params.id, isAdminRole(role), body?.overrideReason);
    return ok(await setLoadStatus(orgId!, params.id, to));
  } catch (e: any) {
    if (e instanceof LedgerValidationError) return bad(e.message);
    console.error("[batches] status failed:", e);
    return bad("Failed to update the batch", 500);
  }
}
