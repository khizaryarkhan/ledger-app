/**
 * GET                                       → the alerts this person may have, and which are on
 * PUT    { kind, threshold?, timeZone }     → tell me about this
 * DELETE ?kind=                             → stop. Always the signed-in person's own.
 */

import { NextRequest } from "next/server";
import { bad, ok, requireOrg } from "@/lib/api";
import { logEvent } from "@/lib/audit";
import { LedgerValidationError } from "@/lib/ledger";
import { isAiCall, sameOrigin, userIdOf } from "@/lib/pax/http";
import { myAlerts, setAlert, stopAlert } from "@/lib/pax/messages-server";
import { rateLimit } from "@/lib/rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";

async function gate(req: NextRequest, write: boolean) {
  const { error, orgId, session } = await requireOrg();
  if (error) return { error, orgId: "", userId: "" };
  const no = (r: Response) => ({ error: r, orgId: "", userId: "" });
  if (isAiCall(session)) return no(bad("PAX Console cannot be used by an AI connection.", 403));
  if (write && !sameOrigin(req)) return no(bad("Cross-origin request refused", 403));
  const userId = userIdOf(session);
  if (write && !(await rateLimit(`pax-message:${userId}`, 60, 300)).ok) return no(bad("Wait a moment and try again.", 429));
  return { error: null, orgId: orgId!, userId };
}
async function change(req: NextRequest, what: { on: boolean; kind: unknown }, act: (orgId: string, userId: string) => Promise<unknown>) {
  const { error, orgId, userId } = await gate(req, true);
  if (error) return error;
  try {
    const got = await act(orgId, userId);
    await logEvent({ orgId, eventType: "pax_alert", actorId: userId, meta: { kind: String(what.kind).slice(0, 24), on: what.on } }).catch(() => {});
    return ok(got);
  } catch (e) { if (e instanceof LedgerValidationError) return bad(e.message); throw e; }
}

export async function GET(req: NextRequest) {
  const { error, orgId, userId } = await gate(req, false);
  return error ?? ok(await myAlerts(orgId, userId));
}
export async function PUT(req: NextRequest) {
  const body = await req.json().catch(() => null);
  return change(req, { on: true, kind: body?.kind }, (orgId, userId) => setAlert(orgId, userId, body));
}
export async function DELETE(req: NextRequest) {
  const kind = req.nextUrl.searchParams.get("kind");
  return change(req, { on: false, kind }, (orgId, userId) => stopAlert(orgId, userId, kind));
}
