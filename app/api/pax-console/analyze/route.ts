// Server-side totals for PAX Console's `analyze` tool: receivables grouped by
// stage / customer / bucket / escalation, payments received in a date range, open
// supplier bills and bank balances.
//
// Read-only. The work lives in lib/pax/analyze-run.ts so that a saved report's Refresh runs the
// same code; this route only signs the caller in, checks the arguments and hands them over.
// Like every PAX Console call it runs as the signed-in user (the tool layer replays the call
// under their token), so rep scope and role checks apply to whoever is asking.

// manifest-body-from: lib/pax/analyze-schema.ts
import { bad, ok, requireOrg } from "@/lib/api";
import { ANALYZE_BODY } from "@/lib/pax/analyze-schema";
import { userIdOf } from "@/lib/pax/http";
import { memberRole } from "@/lib/roles-server";
import { runAnalyzeQuery } from "@/lib/pax/analyze-run";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(req: Request) {
  const { error, orgId, role, repId, session } = await requireOrg();
  if (error) return error;

  const parsed = ANALYZE_BODY.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return bad(parsed.error.issues[0]?.message ?? "Check the arguments.");

  const out = await runAnalyzeQuery({ orgId: orgId!, role, repId, custom: await memberRole(orgId!, userIdOf(session)) }, parsed.data);
  if (out.ok === false) return out.error;
  return ok(out.data);
}
