// Saved reports (Stage 2, "just me"): list your own, save a new one.
// A saved report is a recipe (the analyze lookup definition), never figures. Every query is scoped by
// organisation AND owner, and the definition is validated against the live analyze schema on save.

import { NextRequest } from "next/server";
import { and, count, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { paxSavedReports } from "@/db/schema";
import { bad, ok, requireOrg } from "@/lib/api";
import { logEvent } from "@/lib/audit";
import { isAiCall, sameOrigin, userIdOf } from "@/lib/pax/http";
import { MAX_REPORTS_PER_USER, describeDefinition, parseSaveInput, parseStoredDefinition } from "@/lib/pax/saved-reports";
import { LedgerValidationError } from "@/lib/ledger";
import { mustReach, parseWhen, whenColumns } from "@/lib/pax/messages-server";
import { rateLimit } from "@/lib/rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const isUniqueViolation = (e: any) => e?.code === "23505" || /duplicate key|unique constraint/i.test(String(e?.message ?? ""));

export async function GET() {
  const { error, orgId, session } = await requireOrg();
  if (error) return error;
  if (isAiCall(session)) return bad("PAX Console cannot be read by an AI connection.", 403);
  const rows = await db.select({
    id: paxSavedReports.id, title: paxSavedReports.title, definition: paxSavedReports.definition,
    createdAt: paxSavedReports.createdAt, lastRunAt: paxSavedReports.lastRunAt,
    days: paxSavedReports.sendDays, monthDay: paxSavedReports.sendMonthDay, hour: paxSavedReports.sendHour, timeZone: paxSavedReports.sendTimeZone, lastSentOn: paxSavedReports.lastSentOn, sendNote: paxSavedReports.sendNote,
  }).from(paxSavedReports)
    .where(and(eq(paxSavedReports.orgId, orgId!), eq(paxSavedReports.ownerUserId, userIdOf(session))))
    .orderBy(desc(paxSavedReports.updatedAt)).limit(MAX_REPORTS_PER_USER);
  return ok({
    reports: rows.map((r) => {
      const def = parseStoredDefinition(r.definition);
      // A stored definition that no longer fits is shown as needing attention and is never run.
      return { id: r.id, title: r.title, createdAt: r.createdAt, lastRunAt: r.lastRunAt, needsAttention: def.ok === false, about: def.ok ? describeDefinition(def.value) : null, dates: def.ok ? def.value.dates : null,
        schedule: r.hour === null ? null : { days: r.days, monthDay: r.monthDay, hour: r.hour, timeZone: r.timeZone, lastSentOn: r.lastSentOn, note: r.sendNote } };
    }),
  });
}

export async function POST(req: NextRequest) {
  const { error, orgId, session } = await requireOrg();
  if (error) return error;
  if (isAiCall(session)) return bad("PAX Console cannot be changed by an AI connection.", 403);
  if (!sameOrigin(req)) return bad("Cross-origin request refused", 403);
  const userId = userIdOf(session);
  const limited = await rateLimit(`pax-report-save:${userId}`, 30, 300);
  if (!limited.ok) return bad("You are saving reports quickly. Wait a moment and try again.", 429);

  // Saved and put on a schedule in one go, when it was asked for in the chat.
  const raw = await req.json().catch(() => null), { schedule, ...input } = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : { schedule: undefined };
  const parsed = parseSaveInput(input);
  if (parsed.ok === false) return bad(parsed.error);
  let when = {};
  try { if (schedule !== undefined) { when = whenColumns(parseWhen(schedule), null); await mustReach(orgId!, userId); } } catch (e) { if (e instanceof LedgerValidationError) return bad(e.message); throw e; }

  const [c] = await db.select({ n: count() }).from(paxSavedReports)
    .where(and(eq(paxSavedReports.orgId, orgId!), eq(paxSavedReports.ownerUserId, userId)));
  if (Number(c?.n ?? 0) >= MAX_REPORTS_PER_USER) return bad(`You can keep ${MAX_REPORTS_PER_USER} saved reports. Delete one to save another.`, 409);

  try {
    const [row] = await db.insert(paxSavedReports).values({
      orgId: orgId!, ownerUserId: userId, title: parsed.value.title, definition: parsed.value.definition as any, ...when,
    }).returning({ id: paxSavedReports.id });
    await logEvent({ orgId: orgId!, eventType: "pax_report_saved", actorId: userId, meta: { reportId: row.id, dataset: parsed.value.definition.v === 2 ? parsed.value.definition.report.dataset : parsed.value.definition.body.dataset, dates: parsed.value.definition.dates } });
    return ok({ id: row.id, title: parsed.value.title });
  } catch (e) {
    if (isUniqueViolation(e)) return bad("You already have a report with that name. Choose another name.", 409);
    throw e;
  }
}
