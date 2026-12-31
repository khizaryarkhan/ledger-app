/**
 * POST /api/pax-console/dyeing { report, agent?, today?, tz? } → one dye house report, worked out for the signed-in person.
 *
 * The one door between the agents and the data: read-only, strict about what may be asked, and refused by the same rules as the screens. The
 * chat, a saved report and a click on a row all come through here.
 */

import { bad, ok, requireOrg } from "@/lib/api";
import { logEvent } from "@/lib/audit";
import { localToday } from "@/lib/format";
import { LedgerValidationError } from "@/lib/ledger";
import { userIdOf } from "@/lib/pax/http";
import { REPORT_REQUEST, describeReport } from "@/lib/pax/dyeing/catalog";
import { runReport } from "@/lib/pax/dyeing/run-server";
import { plausibleToday } from "@/lib/pax/saved-reports";
import { rateLimit } from "@/lib/rate-limit";
import { memberRole } from "@/lib/roles-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";
export const maxDuration = 60;

export async function POST(req: Request) {
  const { error, orgId, role, job, session } = await requireOrg();
  if (error) return error;
  const userId = userIdOf(session);
  if (!(await rateLimit(`pax-dyeing:${userId}`, 120, 300)).ok) return bad("Too many reports at once. Wait a moment and try again.", 429);
  const raw = await req.json().catch(() => null), parsed = REPORT_REQUEST.safeParse(raw?.report);
  if (parsed.success === false) return bad(parsed.error.issues[0]?.message ?? "That report cannot be made.");
  const agent = typeof raw?.agent === "string" ? raw.agent.slice(0, 20) : null, today = plausibleToday(String(raw?.today ?? "")) ? String(raw.today) : localToday();
  const log = (outcome: string, rows: number) => logEvent({ orgId: orgId!, eventType: "pax_agent_read", actorId: userId, meta: { agent, about: describeReport(parsed.data), request: parsed.data, outcome, rows } }).catch(e => console.error("[audit] pax agent:", e));
  try {
    const report = await runReport({ orgId: orgId!, role, job: job ?? null, custom: await memberRole(orgId!, userId) }, parsed.data, today, Number(raw?.tz) || 0);
    await log("answered", report.rows.length);
    return ok(report);
  } catch (e) {
    if (e instanceof LedgerValidationError) { await log("refused", 0); return bad(e.message, 403); }
    await log("failed", 0);
    console.error("[pax-dyeing] report failed:", e);
    return bad("This report could not be worked out. Try again.", 500);
  }
}
