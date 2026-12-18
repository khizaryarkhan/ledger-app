/**
 * Capturing customer replies to our AR emails as inbound Communication rows.
 *
 * Shared by the daily cron (app/api/cron/sync-inbound-ar) and the user-triggered
 * "Sync now" (app/api/email/sync-inbox), so there is one matching rule.
 */

import { db } from "@/db";
import { communications } from "@/db/schema";
import { eq, and } from "drizzle-orm";
import { getValidMicrosoftToken } from "@/lib/microsoft";
import { extractEmailRef, headerValue } from "@/lib/email-reply-match";

export async function getOutboundMessageIds(orgId: string): Promise<Set<string>> {
  const rows = await db
    .select({ messageId: communications.messageId })
    .from(communications)
    .where(and(
      eq(communications.orgId, orgId),
      eq(communications.direction, "Outbound"),
    ));
  return new Set(rows.map(r => r.messageId).filter((id): id is string => !!id));
}

export async function getOutboundRefs(orgId: string): Promise<Set<string>> {
  const rows = await db
    .select({ refNumber: communications.refNumber })
    .from(communications)
    .where(and(
      eq(communications.orgId, orgId),
      eq(communications.direction, "Outbound"),
    ));
  return new Set(rows.map(r => (r.refNumber ?? "").toUpperCase()).filter(Boolean));
}

/**
 * Store one reply against the email it answers. `inReplyTo` matches the Message-ID
 * we stored when sending; `ref` (the AR- reference in the subject) is the fallback
 * for transports that issue their own Message-ID, such as Microsoft Graph.
 */
export async function createInboundIfNew(
  orgId: string,
  rfcMessageId: string | null,
  inReplyTo: string | null,
  meta: { subject: string; from: string; sentAt: Date; body: string },
  ref: string | null = null,
): Promise<number> {
  // Dedup: if we already stored this messageId, skip.
  if (rfcMessageId) {
    const [existing] = await db
      .select({ id: communications.id })
      .from(communications)
      .where(and(
        eq(communications.orgId, orgId),
        eq(communications.messageId, rfcMessageId),
      ))
      .limit(1);
    if (existing) return 0;
  }

  // Look up the original outbound communication.
  const [original] = await db
    .select({
      invoiceId:  communications.invoiceId,
      customerId: communications.customerId,
      projectId:  communications.projectId,
      contactId:  communications.contactId,
    })
    .from(communications)
    .where(and(
      eq(communications.orgId, orgId),
      inReplyTo
        ? eq(communications.messageId, inReplyTo)
        : and(eq(communications.refNumber, ref ?? ""), eq(communications.direction, "Outbound")),
    ))
    .limit(1);
  if (!original) return 0;

  await db.insert(communications).values({
    orgId,
    customerId: original.customerId,
    projectId:  original.projectId ?? null,
    invoiceId:  original.invoiceId ?? null,
    contactId:  original.contactId ?? null,
    direction:  "Inbound",
    channel:    "Email",
    subject:    meta.subject,
    sender:     meta.from,
    body:       meta.body,
    messageId:  rfcMessageId,
    inReplyTo,
    matchedBy:  inReplyTo ? "thread" : "ref",
    sentAt:     meta.sentAt,
  });
  return 1;
}

export type InboxPollResult = {
  captured: number;
  /** How many inbox messages were looked at, to tell "nothing arrived" from "nothing matched". */
  scanned: number;
  status: "ok" | "no_connection" | "no_read_access" | "nothing_sent_yet";
};

/**
 * Read a Microsoft org's inbox through Graph and store replies to our emails.
 * A connection made before Mail.ReadWrite was requested gets 401/403 from Graph:
 * reported as "no_read_access" so the caller can ask the org to reconnect.
 */
export async function pollMicrosoftInbox(orgId: string): Promise<InboxPollResult> {
  const token = await getValidMicrosoftToken(orgId);
  if (!token) return { captured: 0, scanned: 0, status: "no_connection" };

  const knownIds  = await getOutboundMessageIds(orgId);
  const knownRefs = await getOutboundRefs(orgId);
  if (!knownIds.size && !knownRefs.size) return { captured: 0, scanned: 0, status: "nothing_sent_yet" };

  const url =
    "https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages" +
    "?$top=50&$orderby=receivedDateTime desc" +
    "&$select=internetMessageId,subject,from,receivedDateTime,body,internetMessageHeaders";
  const res = await fetch(url, {
    headers: {
      Authorization: `Bearer ${token.accessToken}`,
      Prefer: 'outlook.body-content-type="text"',
    },
  });
  if (res.status === 401 || res.status === 403) return { captured: 0, scanned: 0, status: "no_read_access" };
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error?.message ?? `Microsoft inbox list failed (${res.status})`);
  }
  const data = await res.json();
  const messages: any[] = data.value ?? [];
  const ownAddress = (token.email ?? "").toLowerCase();

  let captured = 0;
  for (const m of messages) {
    try {
      captured += await captureMicrosoftMessage(orgId, ownAddress, m, knownIds, knownRefs);
    } catch {}
  }
  return { captured, scanned: messages.length, status: "ok" };
}

/** The Graph fields every capture path needs, so the poll and the webhook ask for the same thing. */
export const GRAPH_MESSAGE_SELECT =
  "internetMessageId,subject,from,receivedDateTime,body,internetMessageHeaders";

/**
 * Store one Graph message if it answers an email we sent. Matches by In-Reply-To,
 * else by the AR- reference in the subject. Our own outgoing mail is ignored.
 */
export async function captureMicrosoftMessage(
  orgId: string,
  ownAddress: string,
  m: any,
  knownIds: Set<string>,
  knownRefs: Set<string>,
): Promise<number> {
  const from: string = m.from?.emailAddress?.address ?? "";
  if (ownAddress && from.toLowerCase() === ownAddress) return 0;

  const inReplyTo = headerValue(m.internetMessageHeaders, "in-reply-to");
  const ref = extractEmailRef(m.subject);
  const threaded = !!inReplyTo && knownIds.has(inReplyTo);
  const byRef = !!ref && knownRefs.has(ref);
  if (!threaded && !byRef) return 0;

  return createInboundIfNew(
    orgId,
    m.internetMessageId ?? null,
    threaded ? inReplyTo : null,
    {
      subject: m.subject ?? "",
      from:    m.from?.emailAddress ? `${m.from.emailAddress.name ?? ""} <${from}>`.trim() : "",
      sentAt:  m.receivedDateTime ? new Date(m.receivedDateTime) : new Date(),
      body:    m.body?.content ?? "",
    },
    threaded ? null : ref,
  );
}

/**
 * Called by the Graph webhook the moment a message arrives: fetch that one message
 * and capture it. Returns 0 when it is not a reply to anything we sent.
 */
export async function captureMicrosoftMessageById(orgId: string, graphMessageId: string): Promise<number> {
  const token = await getValidMicrosoftToken(orgId);
  if (!token) return 0;

  const res = await fetch(
    `https://graph.microsoft.com/v1.0/me/messages/${encodeURIComponent(graphMessageId)}?$select=${GRAPH_MESSAGE_SELECT}`,
    {
      headers: {
        Authorization: `Bearer ${token.accessToken}`,
        Prefer: 'outlook.body-content-type="text"',
      },
    },
  );
  if (!res.ok) return 0;
  const m = await res.json();

  const [knownIds, knownRefs] = await Promise.all([getOutboundMessageIds(orgId), getOutboundRefs(orgId)]);
  return captureMicrosoftMessage(orgId, (token.email ?? "").toLowerCase(), m, knownIds, knownRefs);
}
