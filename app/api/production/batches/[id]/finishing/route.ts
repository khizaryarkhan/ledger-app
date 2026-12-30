/**
 * GET  → the batch's shade checks, top-ups and route steps (no money)
 * POST → { action: "shade" | "topup" | "drain" | "step" | "correct", ... }
 */

import { requireOrg, bad, canWorkFloor } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { isAdminRole, readJson, run } from "@/lib/formulas/route-helpers";
import { addTopUp, correctFinished, drain, finishingState, recordShade, recordStep, topUpItems } from "@/lib/dyeing/finishing-server";
import { consumeOnFinish } from "@/lib/accounting/load-ingredients";
import { refusal } from "@/lib/dyeing/job-duties";
import { LedgerValidationError } from "@/lib/ledger";
import { FLOOR_ROLE } from "@/lib/floor";
import { logEvent } from "@/lib/audit";
import { costOnFinish } from "@/lib/dyeing/service-cost-server";

export const fetchCache = "force-no-store";
export const revalidate = 0;

type Ctx = { params: { id: string } };

export async function GET(_req: Request, { params }: Ctx) {
  const { error, orgId, role } = await requireOrg({ allowFloor: true });
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "manufacturing");
  if (modErr) return modErr;
  if (!canWorkFloor(role)) return bad("You don't have permission to see this batch", 403);
  return run("finishing", async () => ({ ...(await finishingState(orgId!, params.id)), items: await topUpItems(orgId!) }));
}

export async function POST(req: Request, { params }: Ctx) {
  const { error, orgId, role, session, job } = await requireOrg({ allowFloor: true });
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "manufacturing");
  if (modErr) return modErr;
  if (!canWorkFloor(role)) return bad("You don't have permission to work this batch", 403);
  const body = await readJson(req);
  const notTheirs = refusal(job, body?.action === "step" || body?.action === "correct" ? "finish" : "bath");
  if (notTheirs) return bad(notTheirs, 403);
  const actor = ((session?.user as any)?.id ?? null) as string | null;
  return run("finishing step", async () => {
    let chemicals: { posted: boolean; reason?: string } | null = null;
    let finished = false;
    if (body?.action === "shade") await recordShade(orgId!, params.id, body, actor);
    else if (body?.action === "topup") await addTopUp(orgId!, params.id, body);
    else if (body?.action === "drain") {
      await drain(orgId!, params.id, isAdminRole(role), body.overrideReason);
      // The dyes and chemicals are in the bath that has just gone: use them up now. It never fails the drain.
      const used = await consumeOnFinish(orgId!, params.id, actor);
      chemicals = used ? { posted: used.posted, reason: (used as { reason?: string }).reason } : null;
    } else if (body?.action === "step") {
      finished = !!(await recordStep(orgId!, params.id, body, actor));
      if (finished) {
        // Booked at drain; this only does anything if that failed (short stock at the time).
        const used = await consumeOnFinish(orgId!, params.id, actor);
        chemicals = used ? { posted: used.posted, reason: (used as { reason?: string }).reason } : null;
        await costOnFinish(orgId!, params.id);
      }
    } else if (body?.action === "correct") {
      // A finished batch is a record others read, so the shared floor login cannot rewrite it.
      if (role === FLOOR_ROLE) throw new LedgerValidationError("Ask the office to correct a finished weight.");
      const meta = await correctFinished(orgId!, params.id, body);
      await logEvent({ orgId: orgId!, eventType: "batch_weight_corrected", actorId: actor, actorName: session?.user?.name ?? null, meta: { batchId: params.id, ...meta } });
    } else throw new LedgerValidationError("Unknown action");
    // Only whether it worked: no cost figure is ever sent from here.
    return { ...(await finishingState(orgId!, params.id)), chemicals, finished };
  });
}
