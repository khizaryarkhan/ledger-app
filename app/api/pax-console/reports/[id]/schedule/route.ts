/** PUT { days | monthDay, hour, timeZone } → email me this saved report then; DELETE → stop. Always the signed-in person's own report, to their own address. */

import { NextRequest } from "next/server";
import { bad, ok, requireOrg } from "@/lib/api";
import { logEvent } from "@/lib/audit";
import { LedgerValidationError } from "@/lib/ledger";
import { isAiCall, sameOrigin, userIdOf } from "@/lib/pax/http";
import { setSchedule } from "@/lib/pax/messages-server";
import { rateLimit } from "@/lib/rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function change(req: NextRequest, id: string, read: () => Promise<unknown>) {
  const { error, orgId, session } = await requireOrg();
  if (error) return error;
  if (isAiCall(session)) return bad("PAX Console cannot be changed by an AI connection.", 403);
  if (!sameOrigin(req)) return bad("Cross-origin request refused", 403);
  if (!UUID.test(id)) return bad("Report not found.", 404);
  const userId = userIdOf(session);
  if (!(await rateLimit(`pax-message:${userId}`, 60, 300)).ok) return bad("Wait a moment and try again.", 429);
  try {
    const got = await setSchedule(orgId!, userId, id, await read());
    await logEvent({ orgId: orgId!, eventType: "pax_report_schedule", actorId: userId, meta: { reportId: id, on: !!got.schedule, hour: got.schedule?.hour ?? null } }).catch(() => {});
    return ok(got);
  } catch (e) { if (e instanceof LedgerValidationError) return bad(e.message, e.message === "Report not found." ? 404 : 400); throw e; }
}
export const PUT = (req: NextRequest, { params }: { params: { id: string } }) => change(req, params.id, async () => (await req.json().catch(() => undefined)) ?? undefined);
export const DELETE = (req: NextRequest, { params }: { params: { id: string } }) => change(req, params.id, async () => null);
