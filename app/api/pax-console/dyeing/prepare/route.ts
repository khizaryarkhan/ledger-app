/**
 * POST /api/pax-console/dyeing/prepare { request, today?, tz? } → what a change to dye house work would be: { ok, changes: [{ method, path, body, summary, notes }], left } or { ok: false, error }.
 * Writes nothing. The chat stores each change as a card, and it runs only when the person presses Apply.
 */

import { bad, ok, requireOrg } from "@/lib/api";
import { localToday } from "@/lib/format";
import { LedgerValidationError } from "@/lib/ledger";
import { userIdOf } from "@/lib/pax/http";
import { CHANGE_REQUEST } from "@/lib/pax/dyeing/changes";
import { prepareChange } from "@/lib/pax/dyeing/changes-server";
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
  if (!(await rateLimit(`pax-dyeing-prepare:${userId}`, 40, 300)).ok) return bad("Too many changes at once. Wait a moment and try again.", 429);
  const raw = await req.json().catch(() => null), parsed = CHANGE_REQUEST.safeParse(raw?.request);
  if (parsed.success === false) { const i = parsed.error.issues[0]; return ok({ ok: false, error: `${i?.path.join(".") || "The change"}: ${i?.message ?? "cannot be read"}` }); }
  const today = plausibleToday(String(raw?.today ?? "")) ? String(raw.today) : localToday(), tz = Number(raw?.tz);
  try { return ok(await prepareChange({ orgId: orgId!, role, job: job ?? null, custom: await memberRole(orgId!, userId) }, parsed.data, today, Number.isFinite(tz) && Math.abs(tz) <= 840 ? tz : 0)); }
  catch (e) {
    if (e instanceof LedgerValidationError) return ok({ ok: false, error: e.message });
    console.error("[pax-dyeing] preparing a change failed:", e);
    return bad("This change could not be worked out. Try again.", 500);
  }
}
