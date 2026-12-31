// Refresh a saved report. A GET, so a view-only role (refused every POST) can still refresh.
// It runs under the VIEWER's own identity: org, role and rep scope come only from requireOrg(), never from
// the stored report. The stored definition is untrusted and is validated again on every run; one that no
// longer fits is refused whole.

import { NextRequest } from "next/server";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { paxSavedReports } from "@/db/schema";
import { bad, ok, requireOrg } from "@/lib/api";
import { logEvent } from "@/lib/audit";
import { runAnalyzeQuery } from "@/lib/pax/analyze-run";
import { isAiCall, userIdOf } from "@/lib/pax/http";
import { describeDefinition, parseStoredDefinition, plausibleToday, resolveBody, resolveReport } from "@/lib/pax/saved-reports";
import { localToday } from "@/lib/format";
import { LedgerValidationError } from "@/lib/ledger";
import { runReport } from "@/lib/pax/dyeing/run-server";
import { memberRole } from "@/lib/roles-server";
import { rateLimit } from "@/lib/rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const { error, orgId, role, repId, job, session } = await requireOrg();
  if (error) return error;
  if (isAiCall(session)) return bad("PAX Console cannot be driven by an AI connection.", 403);
  if (!UUID.test(params.id)) return bad("Report not found.", 404);
  const userId = userIdOf(session);
  const limited = await rateLimit(`pax-report-run:${userId}`, 60, 300);
  if (!limited.ok) return bad("You are refreshing reports quickly. Wait a moment and try again.", 429);

  const [row] = await db.select().from(paxSavedReports)
    .where(and(eq(paxSavedReports.id, params.id), eq(paxSavedReports.orgId, orgId!), eq(paxSavedReports.ownerUserId, userId))).limit(1);
  if (!row) return bad("Report not found.", 404);

  const def = parseStoredDefinition(row.definition);
  if (def.ok === false) return bad(def.error, 422);

  // "Today" is the viewer's own date, believed only within a day of the server's.
  const asked = req.nextUrl.searchParams.get("today") ?? "";
  const today = plausibleToday(asked) ? asked : localToday();
  if (def.value.v === 2) {
    // Refused, trimmed and worked out exactly as in the chat, for whoever is asking now.
    try {
      const report = await runReport({ orgId: orgId!, role, job: job ?? null, custom: await memberRole(orgId!, userId) }, resolveReport(def.value, today), today, Number(req.nextUrl.searchParams.get("tz")) || 0);
      await db.update(paxSavedReports).set({ lastRunAt: new Date() }).where(and(eq(paxSavedReports.id, row.id), eq(paxSavedReports.orgId, orgId!), eq(paxSavedReports.ownerUserId, userId))).catch(() => {});
      await logEvent({ orgId: orgId!, eventType: "pax_report_run", actorId: userId, meta: { reportId: row.id, dataset: report.dataset, groups: report.rows.length } }).catch(() => {});
      return ok({ title: row.title, about: describeDefinition(def.value), dates: def.value.dates, ranOn: today, dyeing: report });
    } catch (e) {
      if (e instanceof LedgerValidationError) return bad(e.message, 403);
      throw e;
    }
  }
  const body = resolveBody(def.value, today);

  const out = await runAnalyzeQuery({ orgId: orgId!, role, repId, custom: await memberRole(orgId!, userId) }, body);
  if (out.ok === false) return out.error;

  await db.update(paxSavedReports).set({ lastRunAt: new Date() })
    .where(and(eq(paxSavedReports.id, row.id), eq(paxSavedReports.orgId, orgId!), eq(paxSavedReports.ownerUserId, userId))).catch(() => {});
  const data = out.data as { groups?: unknown[]; rows?: unknown[] } | null;
  await logEvent({ orgId: orgId!, eventType: "pax_report_run", actorId: userId, meta: { reportId: row.id, dataset: body.dataset, groups: data?.groups?.length ?? 0, rows: data?.rows?.length ?? 0 } });
  return ok({ title: row.title, about: describeDefinition(def.value), dates: def.value.dates, ranOn: today, result: out.data });
}
