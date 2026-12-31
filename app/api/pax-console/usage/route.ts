/** GET → for admins: who asked how much in the last 30 days, what it cost, and the answers people marked as wrong */

import { and, desc, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { auditEvents, paxFeedback, users } from "@/db/schema";
import { bad, isOrgAdminRole, ok, requireOrg } from "@/lib/api";
import { isAiCall } from "@/lib/pax/http";

export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";

export async function GET() {
  const { error, orgId, role, session } = await requireOrg();
  if (error) return error;
  if (isAiCall(session)) return bad("PAX Console cannot be read by an AI connection.", 403);
  if (!isOrgAdminRole(role)) return bad("Only an admin can see this.", 403);
  const m = (k: string) => sql`(${auditEvents.meta}->>${k})::numeric`, recent = sql`now() - interval '30 days'`;
  const [people, wrong, [marks]] = await Promise.all([
    db.select({
      name: sql<string>`coalesce(max(${users.name}), 'Someone who has left')`, answers: sql<number>`count(*)::int`, tokens: sql<number>`coalesce(sum(${m("promptTokens")} + ${m("completionTokens")}), 0)::bigint::int`,
      costUsd: sql<number | null>`sum(${m("costUsd")})::float8`, unpriced: sql<number>`(count(*) filter (where ${auditEvents.meta}->>'costUsd' is null))::int`, failed: sql<number>`(count(*) filter (where ${auditEvents.meta}->>'outcome' <> 'answered'))::int`,
      seconds: sql<number | null>`(avg(${m("modelMs")} + ${m("toolMs")}) / 1000)::float8`,
    }).from(auditEvents).leftJoin(users, eq(users.id, auditEvents.actorId)).where(and(eq(auditEvents.orgId, orgId!), eq(auditEvents.eventType, "pax_turn"), sql`${auditEvents.occurredAt} > ${recent}`)).groupBy(auditEvents.actorId).orderBy(desc(sql`count(*)`)),
    db.select({ id: paxFeedback.id, by: users.name, question: paxFeedback.question, note: paxFeedback.note, at: paxFeedback.createdAt }).from(paxFeedback).leftJoin(users, eq(users.id, paxFeedback.userId))
      .where(and(eq(paxFeedback.orgId, orgId!), eq(paxFeedback.verdict, "wrong"))).orderBy(desc(paxFeedback.createdAt)).limit(20),
    db.select({ right: sql<number>`(count(*) filter (where ${paxFeedback.verdict} = 'right'))::int`, wrong: sql<number>`(count(*) filter (where ${paxFeedback.verdict} = 'wrong'))::int` }).from(paxFeedback).where(and(eq(paxFeedback.orgId, orgId!), sql`${paxFeedback.createdAt} > ${recent}`)),
  ]);
  return ok({ people, wrong, marks });
}
