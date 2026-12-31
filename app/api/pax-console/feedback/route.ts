/** POST { conversationId?, verdict: "right"|"wrong", note?, question, answer, requests? } → what a person thought of an answer, for the admin and the test set */

import { NextRequest } from "next/server";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { paxConversations, paxFeedback } from "@/db/schema";
import { bad, ok, requireOrg } from "@/lib/api";
import { logEvent } from "@/lib/audit";
import { isAiCall, sameOrigin, userIdOf } from "@/lib/pax/http";
import { REPORT_REQUEST } from "@/lib/pax/dyeing/catalog";
import { rateLimit } from "@/lib/rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const BODY = z.object({
  conversationId: z.string().uuid().optional(), verdict: z.enum(["right", "wrong"]), note: z.string().trim().max(1000).optional(),
  question: z.string().trim().min(1).max(4000), answer: z.string().trim().min(1).max(8000), requests: z.array(REPORT_REQUEST).max(12).optional(),
}).strict();

export async function POST(req: NextRequest) {
  const { error, orgId, session } = await requireOrg();
  if (error) return error;
  if (isAiCall(session)) return bad("PAX Console cannot be changed by an AI connection.", 403);
  if (!sameOrigin(req)) return bad("Cross-origin request refused", 403);
  const userId = userIdOf(session);
  if (!(await rateLimit(`pax-feedback:${userId}`, 30, 300)).ok) return bad("Wait a moment and try again.", 429);
  const p = BODY.safeParse(await req.json().catch(() => null));
  if (p.success === false) return bad("That could not be sent.");
  const b = p.data;
  if (b.conversationId) {
    const [own] = await db.select({ id: paxConversations.id }).from(paxConversations).where(and(eq(paxConversations.id, b.conversationId), eq(paxConversations.userId, userId), eq(paxConversations.orgId, orgId!))).limit(1);
    if (!own) return bad("Conversation not found.", 404);
  }
  await db.insert(paxFeedback).values({ orgId: orgId!, userId, conversationId: b.conversationId ?? null, verdict: b.verdict, note: b.note || null, question: b.question, answer: b.answer, requests: b.requests ?? null });
  logEvent({ orgId: orgId!, eventType: "pax_feedback", actorId: userId, meta: { verdict: b.verdict } }).catch(() => {});
  return ok({ saved: true });
}
