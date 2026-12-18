/**
 * AR reply capture cron — polls each org's email inbox for replies to AR
 * collection emails and auto-creates inbound Communication records linked to
 * the right invoice/customer.
 *
 * Threading: matches the inbound email's In-Reply-To header against
 * communications.message_id stored when the outbound email was sent.
 *
 * Transports supported:
 *   - Gmail OAuth  (requires gmail.readonly — re-auth orgs when ready)
 *   - SMTP/IMAP    (uses same credentials as the configured SMTP transport)
 *   - Microsoft    (requires Mail.Read — re-auth orgs when ready)
 *
 * GET /api/cron/sync-inbound-ar
 * Authorization: Bearer <CRON_SECRET>
 */

import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import { communications, oauthConnections, orgSmtpSettings } from "@/db/schema";
import { eq, and } from "drizzle-orm";
import { getValidGmailToken } from "@/lib/gmail";
import { getValidMicrosoftToken } from "@/lib/microsoft";
import { extractEmailRef, headerValue } from "@/lib/email-reply-match";
import { decryptSecret } from "@/lib/crypto";
import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";

export const runtime = "nodejs";
export const maxDuration = 60;

export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let captured = 0;
  const errors: string[] = [];

  // --- Gmail orgs ---
  const gmailOrgs = await db
    .select({ orgId: oauthConnections.orgId })
    .from(oauthConnections)
    .where(eq(oauthConnections.provider, "gmail"));
  for (const { orgId } of gmailOrgs) {
    if (!orgId) continue;
    try {
      captured += await pollGmailInbox(orgId);
    } catch (e: any) {
      errors.push(`gmail:${orgId}: ${e.message}`);
    }
  }

  // --- SMTP orgs (IMAP with same credentials) ---
  const smtpOrgs = await db.select().from(orgSmtpSettings);
  for (const cfg of smtpOrgs) {
    // Skip orgs already handled by Gmail
    const alreadyGmail = gmailOrgs.some(g => g.orgId === cfg.orgId);
    if (alreadyGmail) continue;
    try {
      captured += await pollSmtpImap(cfg);
    } catch (e: any) {
      // IMAP connection failures are expected when SMTP-only or host doesn't support IMAP.
      console.warn(`[sync-inbound-ar] SMTP IMAP skip for org ${cfg.orgId}: ${e.message}`);
    }
  }

  // --- Microsoft orgs (Graph). A connection made before Mail.ReadWrite was
  // requested has no read access; Graph answers 401/403 and the org is skipped
  // until it reconnects.
  const msOrgs = await db
    .select({ orgId: oauthConnections.orgId })
    .from(oauthConnections)
    .where(eq(oauthConnections.provider, "microsoft"));
  for (const { orgId } of msOrgs) {
    if (!orgId) continue;
    try {
      captured += await pollMicrosoftInbox(orgId);
    } catch (e: any) {
      errors.push(`microsoft:${orgId}: ${e.message}`);
    }
  }

  return NextResponse.json({ ok: true, captured, errors: errors.length ? errors : undefined });
}

// ---------------------------------------------------------------------------
// Gmail inbox poll
// ---------------------------------------------------------------------------
async function pollGmailInbox(orgId: string): Promise<number> {
  const token = await getValidGmailToken(orgId);
  if (!token) return 0;

  // Load outbound messageIds for this org to match against
  const knownSet = await getOutboundMessageIds(orgId);
  if (!knownSet.size) return 0;

  // List recent INBOX messages. 403 = missing gmail.readonly scope → skip silently.
  const listRes = await fetch(
    "https://gmail.googleapis.com/gmail/v1/users/me/messages?labelIds=INBOX&maxResults=50",
    { headers: { Authorization: `Bearer ${token.accessToken}` } },
  );
  if (!listRes.ok) {
    if (listRes.status === 403) return 0; // scope not yet granted
    const err = await listRes.json().catch(() => ({}));
    throw new Error(err.error?.message ?? `Gmail list failed (${listRes.status})`);
  }
  const listData = await listRes.json();
  const gmailIds: string[] = (listData.messages || []).map((m: any) => m.id);

  let captured = 0;
  for (const gmailMsgId of gmailIds) {
    try {
      const msgRes = await fetch(
        `https://gmail.googleapis.com/gmail/v1/users/me/messages/${gmailMsgId}` +
          `?format=metadata&metadataHeaders=Message-ID&metadataHeaders=In-Reply-To` +
          `&metadataHeaders=Subject&metadataHeaders=From&metadataHeaders=Date`,
        { headers: { Authorization: `Bearer ${token.accessToken}` } },
      );
      if (!msgRes.ok) continue;
      const msg = await msgRes.json();

      const headers: Record<string, string> = {};
      for (const h of (msg.payload?.headers ?? [])) {
        headers[(h.name as string).toLowerCase()] = h.value as string;
      }

      const inReplyTo = headers["in-reply-to"];
      if (!inReplyTo || !knownSet.has(inReplyTo)) continue;

      const rfcMessageId = headers["message-id"] ?? null;
      captured += await createInboundIfNew(orgId, rfcMessageId, inReplyTo, {
        subject: headers["subject"] ?? "",
        from:    headers["from"] ?? "",
        sentAt:  headers["date"] ? new Date(headers["date"]) : new Date(),
        body:    "",
      });
    } catch {}
  }
  return captured;
}

// ---------------------------------------------------------------------------
// SMTP/IMAP poll
// ---------------------------------------------------------------------------
async function pollSmtpImap(cfg: typeof orgSmtpSettings.$inferSelect): Promise<number> {
  const pass = decryptSecret(cfg.pass);
  if (!cfg.host || !cfg.user || !pass) return 0;

  const knownSet = await getOutboundMessageIds(cfg.orgId);
  if (!knownSet.size) return 0;

  // Derive IMAP host: smtp.X → imap.X, otherwise try same host.
  const imapHost = cfg.host.replace(/^smtp\./, "imap.");

  const client = new ImapFlow({
    host:          imapHost,
    port:          993,
    secure:        true,
    auth:          { user: cfg.user, pass },
    logger:        false,
    socketTimeout: 15_000,
  } as any);

  let captured = 0;
  await client.connect();
  try {
    const lock = await client.getMailboxLock("INBOX");
    try {
      const status: any = client.mailbox;
      const total = (status?.exists as number) ?? 0;
      if (total === 0) return 0;
      const start = Math.max(1, total - 60 + 1);

      for await (const msg of client.fetch(`${start}:*`, { source: true })) {
        try {
          const parsed = await simpleParser(msg.source as Buffer);
          const inReplyTo = parsed.inReplyTo;
          if (!inReplyTo || !knownSet.has(inReplyTo)) continue;
          captured += await createInboundIfNew(cfg.orgId, parsed.messageId ?? null, inReplyTo, {
            subject: parsed.subject ?? "",
            from:    parsed.from?.text ?? "",
            sentAt:  parsed.date ?? new Date(),
            body:    parsed.text ?? parsed.html ?? "",
          });
        } catch {}
      }
    } finally {
      lock.release();
    }
  } finally {
    await client.logout();
  }
  return captured;
}

// ---------------------------------------------------------------------------
// Microsoft (Graph) inbox poll
// ---------------------------------------------------------------------------
async function pollMicrosoftInbox(orgId: string): Promise<number> {
  const token = await getValidMicrosoftToken(orgId);
  if (!token) return 0;

  const knownIds  = await getOutboundMessageIds(orgId);
  const knownRefs = await getOutboundRefs(orgId);
  if (!knownIds.size && !knownRefs.size) return 0;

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
  // 401/403: this connection was made send-only. Skip until the org reconnects.
  if (res.status === 401 || res.status === 403) return 0;
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error?.message ?? `Microsoft inbox list failed (${res.status})`);
  }
  const data = await res.json();
  const ownAddress = (token.email ?? "").toLowerCase();

  let captured = 0;
  for (const m of data.value ?? []) {
    try {
      const from: string = m.from?.emailAddress?.address ?? "";
      if (ownAddress && from.toLowerCase() === ownAddress) continue; // our own mail

      const inReplyTo = headerValue(m.internetMessageHeaders, "in-reply-to");
      const ref = extractEmailRef(m.subject);
      const threaded = !!inReplyTo && knownIds.has(inReplyTo);
      const byRef = !!ref && knownRefs.has(ref);
      if (!threaded && !byRef) continue;

      captured += await createInboundIfNew(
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
    } catch {}
  }
  return captured;
}

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------
async function getOutboundRefs(orgId: string): Promise<Set<string>> {
  const rows = await db
    .select({ refNumber: communications.refNumber })
    .from(communications)
    .where(and(
      eq(communications.orgId, orgId),
      eq(communications.direction, "Outbound"),
    ));
  return new Set(rows.map(r => (r.refNumber ?? "").toUpperCase()).filter(Boolean));
}

async function getOutboundMessageIds(orgId: string): Promise<Set<string>> {
  const rows = await db
    .select({ messageId: communications.messageId })
    .from(communications)
    .where(and(
      eq(communications.orgId, orgId),
      eq(communications.direction, "Outbound"),
    ));
  return new Set(rows.map(r => r.messageId).filter((id): id is string => !!id));
}

async function createInboundIfNew(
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

  // Look up the original outbound communication by its messageId.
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
