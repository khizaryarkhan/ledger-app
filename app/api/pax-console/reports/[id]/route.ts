// One saved report: delete it. Only its owner, in the organisation it was saved in.

import { NextRequest } from "next/server";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { paxSavedReports } from "@/db/schema";
import { bad, ok, requireOrg } from "@/lib/api";
import { logEvent } from "@/lib/audit";
import { isAiCall, sameOrigin, userIdOf } from "@/lib/pax/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function DELETE(req: NextRequest, { params }: { params: { id: string } }) {
  const { error, orgId, session } = await requireOrg();
  if (error) return error;
  if (isAiCall(session)) return bad("PAX Console cannot be changed by an AI connection.", 403);
  if (!sameOrigin(req)) return bad("Cross-origin request refused", 403);
  if (!UUID.test(params.id)) return bad("Report not found.", 404);
  const userId = userIdOf(session);
  // Owner and organisation sit inside the WHERE clause, so a guessed id changes nothing and reads as not found.
  const gone = await db.delete(paxSavedReports)
    .where(and(eq(paxSavedReports.id, params.id), eq(paxSavedReports.orgId, orgId!), eq(paxSavedReports.ownerUserId, userId)))
    .returning({ id: paxSavedReports.id });
  if (!gone.length) return bad("Report not found.", 404);
  await logEvent({ orgId: orgId!, eventType: "pax_report_deleted", actorId: userId, meta: { reportId: params.id } });
  return ok({ deleted: true });
}
