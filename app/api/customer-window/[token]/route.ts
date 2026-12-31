/**
 * Customer window: public, opened by a private address, scoped to ONE customer of one organisation.
 *
 * GET  → that customer's orders, lab dips waiting for them, approved colours and papers
 * POST { dipId, decision, reason?, saidBy, note? } → their answer to a lab dip, kept for the lab to record
 *
 * Rate-limited per address of the caller and per window, because nobody is signed in.
 */
import { NextResponse } from "next/server";
import { rateLimit, clientIp } from "@/lib/rate-limit";
import { LedgerValidationError } from "@/lib/ledger";
import { logEvent } from "@/lib/audit";
import { answerFromWindow, markOpened, windowByToken, windowView } from "@/lib/dyeing/customer-window-server";

export const runtime = "nodejs";
export const fetchCache = "force-no-store";
export const revalidate = 0;

const NONE = { error: "This link is not active. Ask your dye house for a new one." };
const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
type Ctx = { params: { token: string } };

export async function GET(req: Request, { params }: Ctx) {
  if (!(await rateLimit(`customer-window-get:${clientIp(req)}`, 60, 60)).ok) return json({ error: "Too many requests. Wait a minute." }, 429);
  const key = await windowByToken(params.token);
  if (!key) return json(NONE, 404);
  // And per window, so a link that got around cannot be used to keep the database busy.
  if (!(await rateLimit(`customer-window-get-window:${key.id}`, 60, 60)).ok) return json({ error: "Too many requests. Wait a minute." }, 429);
  try {
    const view = await windowView(key);
    await markOpened(key).catch(e => console.error("[customer-window] opened:", e));
    return json(view);
  } catch (e) { console.error("[customer-window] view failed:", e); return json({ error: "Could not load this page. Please try again." }, 500); }
}

export async function POST(req: Request, { params }: Ctx) {
  if (!(await rateLimit(`customer-window-post:${clientIp(req)}`, 20, 600)).ok) return json({ error: "Too many answers. Wait a few minutes." }, 429);
  const key = await windowByToken(params.token);
  if (!key) return json(NONE, 404);
  if (!(await rateLimit(`customer-window-post-window:${key.id}`, 40, 600)).ok) return json({ error: "Too many answers. Wait a few minutes." }, 429);
  const text = await req.text().catch(() => "");
  if (text.length > 5000) return json({ error: "That answer is too long." }, 400);
  let body: unknown = null;
  try { body = JSON.parse(text); } catch { return json({ error: "That answer could not be read." }, 400); }
  try {
    const done = await answerFromWindow(key, body);
    logEvent({ orgId: key.orgId, eventType: "customer_window_answer", customerId: key.partyId, actorName: `${done.reply.saidBy} (customer window)`, meta: { sampleId: done.sampleId, dipId: done.reply.dipId, decision: done.reply.decision } })
      .catch(e => console.error("[audit] customer window answer:", e));
    return json({ saved: true });
  } catch (e) {
    if (e instanceof LedgerValidationError) return json({ error: e.message }, 400);
    console.error("[customer-window] answer failed:", e);
    return json({ error: "Your answer was not saved. Please try again." }, 500);
  }
}
