/**
 * Microsoft Graph change-notification endpoint for Outlook inboxes.
 *
 * Graph calls this when a message arrives, so customer replies reach the
 * Customer Inbox within seconds (see lib/ms-mail-subscription.ts).
 *
 * Two kinds of call, both POST and both unauthenticated by design (Graph holds
 * no login):
 *   1. Subscription validation: Graph sends ?validationToken=... and requires it
 *      echoed back as text/plain within 10 seconds.
 *   2. Notifications: a JSON body listing changed messages. Each carries the
 *      clientState we issued, which names the org and is checked with an HMAC, so
 *      a forged request can neither pick an org nor trigger a read.
 *
 * Always answers 202 quickly; a notification we cannot match is dropped, never an error.
 */

import { NextResponse } from "next/server";
import { verifyClientState } from "@/lib/ms-mail-subscription";
import { captureMicrosoftMessageById } from "@/lib/inbound-ar";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

// A subscription batches changes; cap the work per call so one request cannot fan out.
const MAX_PER_REQUEST = 20;

export async function POST(req: Request) {
  const validationToken = new URL(req.url).searchParams.get("validationToken");
  if (validationToken) {
    return new Response(validationToken, { status: 200, headers: { "Content-Type": "text/plain" } });
  }

  const body = await req.json().catch(() => null);
  const items: any[] = Array.isArray(body?.value) ? body.value.slice(0, MAX_PER_REQUEST) : [];

  await Promise.allSettled(
    items.map(async (n) => {
      const orgId = verifyClientState(n?.clientState);
      if (!orgId) return;
      if (n?.changeType && n.changeType !== "created") return;
      const id: string | undefined = n?.resourceData?.id ?? String(n?.resource ?? "").split("/").pop();
      if (!id) return;
      await captureMicrosoftMessageById(orgId, id);
    }),
  );

  return new NextResponse(null, { status: 202 });
}
