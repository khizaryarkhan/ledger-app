/**
 * Messages on the customer window: public, opened by the same private address, scoped to that ONE customer.
 *
 * GET  → what was written, on both sides
 * POST { orderId?, body, saidBy, aboutColour? } → write to the dye house. Words only: it approves and changes nothing
 */
import { NextResponse } from "next/server";
import { rateLimit, clientIp } from "@/lib/rate-limit";
import { LedgerValidationError } from "@/lib/ledger";
import { logEvent } from "@/lib/audit";
import { windowByToken } from "@/lib/dyeing/customer-window-server";
import { messageFromWindow, windowMessages } from "@/lib/dyeing/customer-messages-server";

export const runtime = "nodejs";
export const fetchCache = "force-no-store";
export const revalidate = 0;

const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
const BUSY = { error: "Too many messages. Wait a few minutes." }, NONE = { error: "This link is not active. Ask your dye house for a new one." };
type Ctx = { params: { token: string } };

export async function GET(req: Request, { params }: Ctx) {
  if (!(await rateLimit(`customer-window-msgs:${clientIp(req)}`, 60, 60)).ok) return json(BUSY, 429);
  const key = await windowByToken(params.token);
  if (!key) return json(NONE, 404);
  if (!(await rateLimit(`customer-window-msgs-window:${key.id}`, 120, 60)).ok) return json(BUSY, 429);
  try { return json({ messages: await windowMessages(key) }); }
  catch (e) { console.error("[customer-window] messages failed:", e); return json({ error: "Could not load the messages." }, 500); }
}

export async function POST(req: Request, { params }: Ctx) {
  if (!(await rateLimit(`customer-window-say:${clientIp(req)}`, 20, 600)).ok) return json(BUSY, 429);
  const key = await windowByToken(params.token);
  if (!key) return json(NONE, 404);
  if (!(await rateLimit(`customer-window-say-window:${key.id}`, 40, 600)).ok) return json(BUSY, 429);
  const text = await req.text().catch(() => "");
  if (text.length > 15000) return json({ error: "That message is too long." }, 400);
  let body: unknown = null;
  try { body = JSON.parse(text); } catch { return json({ error: "That message could not be read." }, 400); }
  try {
    const done = await messageFromWindow(key, body);
    logEvent({ orgId: key.orgId, eventType: "customer_window_message", customerId: key.partyId, actorName: `${done.author} (customer window)`, meta: { orderId: done.orderId } }).catch(e => console.error("[audit] customer message:", e));
    return json({ saved: true });
  } catch (e) {
    if (e instanceof LedgerValidationError) return json({ error: e.message }, 400);
    console.error("[customer-window] message failed:", e);
    return json({ error: "Your message was not sent. Please try again." }, 500);
  }
}
