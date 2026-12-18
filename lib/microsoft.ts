/**
 * Shared Microsoft / Outlook helpers — token refresh and send via Graph API.
 * Mirrors the Gmail helper pattern (lib/gmail.ts).
 *
 * OAuth app registration required in Azure AD:
 *   - Redirect URI: MICROSOFT_REDIRECT_URI
 *   - Scopes: Mail.Send, User.Read, offline_access
 *   - Account type: Accounts in any organizational directory and personal Microsoft accounts
 *
 * Environment variables:
 *   MICROSOFT_CLIENT_ID
 *   MICROSOFT_CLIENT_SECRET
 *   MICROSOFT_REDIRECT_URI
 */

import { db } from "@/db";
import { oauthConnections } from "@/db/schema";
import { and, eq } from "drizzle-orm";
import { encryptSecret, decryptSecret } from "@/lib/crypto";

export async function getValidMicrosoftToken(orgId: string) {
  const [token] = await db
    .select()
    .from(oauthConnections)
    .where(and(eq(oauthConnections.orgId, orgId), eq(oauthConnections.provider, "microsoft")))
    .limit(1);
  if (!token) return null;

  // Tokens are encrypted at rest — decrypt for use (legacy plaintext passes through).
  const refreshToken = decryptSecret(token.refreshToken)!;
  const accessToken  = decryptSecret(token.accessToken)!;

  const now = Date.now();
  const expiresAt = new Date(token.accessTokenExpiresAt).getTime();

  // Refresh if within 5 minutes of expiry
  if (expiresAt - now < 5 * 60 * 1000) {
    const res = await fetch(
      `https://login.microsoftonline.com/common/oauth2/v2.0/token`,
      {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          client_id:     process.env.MICROSOFT_CLIENT_ID!,
          client_secret: process.env.MICROSOFT_CLIENT_SECRET!,
          refresh_token: refreshToken,
          grant_type:    "refresh_token",
          // No `scope`: Microsoft then re-issues exactly what this org consented
          // to. Naming the wider read scopes here would make every send-only
          // connection (made before they existed) fail to refresh.
        }),
      }
    );
    if (!res.ok) {
      console.error("Microsoft token refresh failed:", await res.text());
      return { ...token, accessToken, refreshToken }; // stale token — surfaces a clear error at send
    }
    const data = await res.json();
    await db
      .update(oauthConnections)
      .set({
        accessToken:          encryptSecret(data.access_token)!,
        refreshToken:         data.refresh_token ? encryptSecret(data.refresh_token)! : token.refreshToken,
        accessTokenExpiresAt: new Date(now + (data.expires_in || 3600) * 1000),
        updatedAt:            new Date(),
      })
      .where(eq(oauthConnections.id, token.id));
    return { ...token, accessToken: data.access_token, refreshToken };
  }

  return { ...token, accessToken, refreshToken };
}

/**
 * Custom headers for a Graph sendMail call.
 *
 * Graph rejects the WHOLE send if any internetMessageHeaders name does not start
 * with "x-" ("The internet message header name 'Message-ID' should start with
 * 'x-'"), and it assigns the real Message-ID, In-Reply-To and References itself.
 * So our own message id and the reply anchor travel as x- headers only; they
 * identify the message in our records but do not drive mail-client threading.
 */
export function microsoftInternetHeaders(opts: {
  messageId?: string;
  inReplyTo?: string;
}): Array<{ name: string; value: string }> {
  const headers: Array<{ name: string; value: string }> = [];
  if (opts.messageId) headers.push({ name: "x-ledger-message-id", value: opts.messageId });
  if (opts.inReplyTo) headers.push({ name: "x-ledger-in-reply-to", value: opts.inReplyTo });
  return headers;
}

/**
 * Send an email via Microsoft Graph API.
 * Supports HTML body, CC, BCC and PDF attachments. See microsoftInternetHeaders
 * for why the Message-ID / threading headers are not set directly.
 */
export async function sendMicrosoft(
  accessToken: string,
  opts: {
    to: string;
    subject: string;
    body: string;
    cc?: string;
    bcc?: string;
    inReplyTo?: string;
    messageId?: string;
    attachments?: Array<{ filename: string; content: Buffer; contentType: string }>;
  }
) {
  // Parse comma-separated recipients into Graph API format
  const parseRecipients = (addr: string) =>
    addr.split(",").map(e => ({ emailAddress: { address: e.trim() } })).filter(r => r.emailAddress.address);

  // Bodies are HTML (branded templates). Convert plain-text newlines if a
  // caller passes plain text, and send as HTML so it's never shown raw.
  const looksHtml = /<[a-z!/][\s\S]*>/i.test(opts.body);
  const htmlBody = looksHtml ? opts.body : opts.body.replace(/\n/g, "<br>");

  const internetMessageHeaders = microsoftInternetHeaders(opts);

  const message: Record<string, any> = {
    subject: opts.subject,
    body: {
      contentType: "HTML",
      content: htmlBody,
    },
    toRecipients: parseRecipients(opts.to),
    ...(opts.cc  ? { ccRecipients:  parseRecipients(opts.cc)  } : {}),
    ...(opts.bcc ? { bccRecipients: parseRecipients(opts.bcc) } : {}),
    ...(internetMessageHeaders.length ? { internetMessageHeaders } : {}),
  };

  if (opts.attachments && opts.attachments.length > 0) {
    message.attachments = opts.attachments.map(att => ({
      "@odata.type":  "#microsoft.graph.fileAttachment",
      name:           att.filename,
      contentType:    att.contentType,
      contentBytes:   att.content.toString("base64"),
    }));
  }

  const res = await fetch("https://graph.microsoft.com/v1.0/me/sendMail", {
    method: "POST",
    headers: {
      Authorization:  `Bearer ${accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ message, saveToSentItems: true }),
  });

  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    const msg = err.error?.message ?? `Microsoft Graph send failed (${res.status})`;
    throw new Error(msg);
  }
}
