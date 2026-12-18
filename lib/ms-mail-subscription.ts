/**
 * Microsoft Graph change notifications for a connected Outlook inbox.
 *
 * Instead of polling, Graph calls our webhook (/api/public/ms-mail-webhook) the
 * moment a message lands in the inbox, so a customer reply reaches the Customer
 * Inbox within seconds. A mail subscription lives for at most ~3 days, so it is
 * renewed by the daily cron; the state is held by Graph itself (we list our own
 * subscriptions), so there is no table to keep in step.
 */

import { createHmac, timingSafeEqual } from "node:crypto";
import { getValidMicrosoftToken } from "@/lib/microsoft";

const GRAPH = "https://graph.microsoft.com/v1.0";
const RESOURCE = "me/mailFolders('inbox')/messages";
// Graph allows 4230 minutes for Outlook messages; stay a little under.
const LIFETIME_MINUTES = 4200;
// Renew when less than a day remains, so a missed cron run does not lapse it.
const RENEW_BELOW_MS = 24 * 60 * 60 * 1000;

function secret(): string {
  const s = process.env.AUTH_SECRET || process.env.NEXTAUTH_SECRET;
  if (!s) throw new Error("AUTH_SECRET is not set");
  return s;
}

const mac = (orgId: string): string =>
  createHmac("sha256", secret()).update(`ms-mail:${orgId}`).digest("hex").slice(0, 40);

/** The value Graph echoes back with every notification: names the org and proves it is ours. */
export function signClientState(orgId: string): string {
  return `${orgId}.${mac(orgId)}`;
}

/** The org a clientState belongs to, or null if it was not issued by us. */
export function verifyClientState(clientState: unknown): string | null {
  if (typeof clientState !== "string") return null;
  const dot = clientState.lastIndexOf(".");
  if (dot < 1) return null;
  const orgId = clientState.slice(0, dot);
  const given = Buffer.from(clientState.slice(dot + 1));
  const want = Buffer.from(mac(orgId));
  if (given.length !== want.length || !timingSafeEqual(given, want)) return null;
  return orgId;
}

/** Public https URL Graph posts to. Never derived from a request header. */
export function webhookUrl(): string | null {
  for (const key of ["AUTH_URL", "NEXTAUTH_URL", "NEXT_PUBLIC_APP_URL"]) {
    const v = process.env[key];
    if (v) return `${v.replace(/\/+$/, "")}/api/public/ms-mail-webhook`;
  }
  return null;
}

export type SubscriptionResult =
  | { status: "created" | "renewed" | "active"; expiresAt: string }
  | { status: "no_connection" | "no_read_access" | "no_public_url" }
  | { status: "error"; message: string };

const expiryIso = (): string => new Date(Date.now() + LIFETIME_MINUTES * 60_000).toISOString();

/** Make sure this org's inbox has a live subscription: create it, or renew it if it is about to lapse. */
export async function ensureInboxSubscription(orgId: string): Promise<SubscriptionResult> {
  const notificationUrl = webhookUrl();
  if (!notificationUrl) return { status: "no_public_url" };

  const token = await getValidMicrosoftToken(orgId);
  if (!token) return { status: "no_connection" };
  const headers = { Authorization: `Bearer ${token.accessToken}`, "Content-Type": "application/json" };

  try {
    const list = await fetch(`${GRAPH}/subscriptions`, { headers });
    if (list.status === 401 || list.status === 403) return { status: "no_read_access" };
    if (!list.ok) return { status: "error", message: `list subscriptions failed (${list.status})` };

    const mine = ((await list.json()).value ?? []).find(
      (s: any) => s.notificationUrl === notificationUrl && String(s.resource).toLowerCase().includes("mailfolders"),
    );

    if (mine) {
      const left = new Date(mine.expirationDateTime).getTime() - Date.now();
      if (left > RENEW_BELOW_MS) return { status: "active", expiresAt: mine.expirationDateTime };
      const patch = await fetch(`${GRAPH}/subscriptions/${mine.id}`, {
        method: "PATCH",
        headers,
        body: JSON.stringify({ expirationDateTime: expiryIso() }),
      });
      if (patch.ok) return { status: "renewed", expiresAt: (await patch.json()).expirationDateTime };
      // Could not renew (already gone): fall through and create a fresh one.
    }

    const create = await fetch(`${GRAPH}/subscriptions`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        changeType: "created",
        notificationUrl,
        resource: RESOURCE,
        expirationDateTime: expiryIso(),
        clientState: signClientState(orgId),
      }),
    });
    if (create.status === 401 || create.status === 403) return { status: "no_read_access" };
    if (!create.ok) {
      const err = await create.json().catch(() => ({}));
      return { status: "error", message: err.error?.message ?? `create subscription failed (${create.status})` };
    }
    return { status: "created", expiresAt: (await create.json()).expirationDateTime };
  } catch (e: any) {
    return { status: "error", message: e?.message ?? "subscription failed" };
  }
}
