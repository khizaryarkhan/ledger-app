/**
 * The EDI gateway watchdog, db half (rules: ./gateway-health.ts). Run every few minutes by the Inngest job.
 *
 * For each live gateway credential: read what the courier last said about its host, count the files it has given up on,
 * ask the rules what is wrong, and tell that organisation's admins (an in-app notification and an email). A problem
 * that persists is repeated every ALERT_REPEAT_HOURS, not on every run; both channels are idempotent per window, so a
 * retried run never alerts twice. Alerts are a courtesy about something that already happened, so a failure to send
 * one is logged and never stops the other gateways from being checked.
 */

import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { ediGateways, ediMessages, organisations, userOrganisations, users } from "@/db/schema";
import { notify } from "@/lib/notifications/notify";
import { sendSystemEmail, getAppUrl } from "@/lib/system-mailer";
import { MAX_DELIVERY_ATTEMPTS } from "@/lib/edi/gateway-auth";
import { alertSourceId, assessGateway, parseGatewayStatus, type GatewayProblem } from "@/lib/edi/gateway-health";

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] as string));

/** The courier's host report. Judged later by the watchdog; here it is only validated and kept. */
export async function recordGatewayStatus(gatewayId: string, orgId: string, body: unknown): Promise<boolean> {
  const status = parseGatewayStatus(body);
  if (!status) return false;
  await db.update(ediGateways).set({ status, statusAt: new Date() }).where(and(eq(ediGateways.id, gatewayId), eq(ediGateways.orgId, orgId)));
  return true;
}

async function adminsOf(orgId: string) {
  return db.select({ id: users.id, email: users.email }).from(userOrganisations)
    .innerJoin(users, eq(users.id, userOrganisations.userId))
    .where(and(eq(userOrganisations.orgId, orgId), inArray(userOrganisations.role, ["company_admin", "super_admin"]), eq(users.status, "Active")));
}

async function sendAlertEmail(to: string, orgName: string, gatewayName: string, problems: readonly GatewayProblem[]) {
  const items = problems.map((p) => `<li>${esc(p.message)}</li>`).join("");
  await sendSystemEmail({
    to,
    subject: `EDI gateway needs attention: ${gatewayName}`,
    html: `<p>The EDI gateway <b>${esc(gatewayName)}</b> for ${esc(orgName)} has a problem:</p><ul>${items}</ul>`
      + `<p>Open <a href="${getAppUrl()}/supply-chain/edi">Supply Chain, EDI</a> to see the files. This message repeats every few hours while the problem remains.</p>`,
  });
}

export interface WatchdogResult { checked: number; alerted: number }

export async function runGatewayWatchdog(now: Date = new Date()): Promise<WatchdogResult> {
  const gateways = await db.select({
    id: ediGateways.id, orgId: ediGateways.orgId, name: ediGateways.name,
    lastUsedAt: ediGateways.lastUsedAt, status: ediGateways.status, statusAt: ediGateways.statusAt,
  }).from(ediGateways).where(isNull(ediGateways.revokedAt));

  let alerted = 0;
  for (const g of gateways) {
    try {
      const [stuck] = await db.select({ n: sql<number>`count(*)::int` }).from(ediMessages).where(and(
        eq(ediMessages.orgId, g.orgId), eq(ediMessages.direction, "out"), eq(ediMessages.status, "generated"),
        sql`${ediMessages.deliveryAttempts} >= ${MAX_DELIVERY_ATTEMPTS}`));
      const problems = assessGateway({
        lastUsedAt: g.lastUsedAt, status: parseGatewayStatus(g.status), statusAt: g.statusAt, stuckFiles: Number(stuck?.n ?? 0),
      }, now);
      if (problems.length === 0) continue;

      const sourceId = alertSourceId(g.id, problems, now);
      const admins = await adminsOf(g.orgId);
      const [org] = await db.select({ name: organisations.name }).from(organisations).where(eq(organisations.id, g.orgId)).limit(1);
      await notify(g.orgId, admins.map((a) => ({
        userId: a.id, kind: "gateway_problem" as const, title: `EDI gateway "${g.name}" needs attention`,
        body: problems.map((p) => p.message).join(" "), href: "/supply-chain/edi", sourceType: "edi_gateway", sourceId,
      })));
      // The notification table is the idempotency record: the email goes out only when this window's notification was new.
      const fresh = await db.execute(sql`select count(*)::int as n from notifications where org_id = ${g.orgId} and kind = 'gateway_problem' and source_id = ${sourceId} and created_at > ${new Date(now.getTime() - 60_000)}`);
      const justCreated = Number(((fresh as any).rows ?? fresh)[0]?.n ?? 0) > 0;
      if (justCreated) {
        for (const a of admins) {
          await sendAlertEmail(a.email, org?.name ?? "your organisation", g.name, problems)
            .catch((e) => console.error("[edi-gateway-watchdog] alert email failed", { gatewayId: g.id, e: String(e?.message ?? e) }));
        }
        alerted++;
      }
    } catch (e) {
      console.error("[edi-gateway-watchdog] check failed", { gatewayId: g.id, e });
    }
  }
  return { checked: gateways.length, alerted };
}
