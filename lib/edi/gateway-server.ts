/**
 * EDI gateway, the server half (0153). The gateway is the SFTP / AS2 server that carries files; it is a THIN courier:
 * partner profiles, control numbers, translation and acknowledgements all stay in the app.
 *
 *   inbound   the gateway posts a file the partner sent → receiveEdiFile (the same path a person's upload takes)
 *   outbound  the gateway CLAIMS files that are ready, delivers them, then reports each as delivered or failed
 *             → a delivered file is marked sent exactly as a person's "Mark sent" does it
 *
 * Isolation is enforced HERE, not by folder names: the credential names one organisation, and every query below
 * carries that organisation. A request body is never read for an org id. Nothing in this file posts stock or ledger.
 */

import { and, eq, desc, inArray, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { ediGateways, ediMessages, ediPartners } from "@/db/schema";
import { requireModule } from "@/lib/modules-server";
import { rateLimit } from "@/lib/rate-limit";
import { logEvent } from "@/lib/audit";
import { EdiError, markMessageSent } from "@/lib/edi/edi-server";
import { receiveEdiFile } from "@/lib/edi/inbound-server";
import {
  CLAIM_STALE_MINUTES, MAX_DELIVERY_ATTEMPTS, gatewayNameError, gatewayTokenFrom, hashGatewayToken, newGatewayToken,
} from "@/lib/edi/gateway-auth";

const MAX_ACTIVE_GATEWAYS = 10;
const CALLS_PER_MINUTE = 1200;
const CALLS_PER_IP_PER_MINUTE = 600;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type GatewayAuth = { ok: true; orgId: string; gatewayId: string } | { ok: false; status: number; error: string };

/** Who is calling? The credential in the Authorization header: one organisation, never anything the body says. */
export async function authenticateGateway(req: Request): Promise<GatewayAuth> {
  const token = gatewayTokenFrom(req.headers.get("authorization"));
  if (!token) return { ok: false, status: 401, error: "Missing or malformed gateway credential." };
  // Before the lookup: an anonymous caller with a well-formed guess must not be able to load the database for free.
  const ip = (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() || "unknown";
  const ipLimit = await rateLimit(`edi-gateway-ip:${ip}`, CALLS_PER_IP_PER_MINUTE, 60);
  if (!ipLimit.ok) return { ok: false, status: 429, error: `Too many calls. Retry in ${ipLimit.retryAfter} seconds.` };
  const [g] = await db.select({ id: ediGateways.id, orgId: ediGateways.orgId }).from(ediGateways)
    .where(and(eq(ediGateways.tokenHash, hashGatewayToken(token)), isNull(ediGateways.revokedAt))).limit(1);
  if (!g) return { ok: false, status: 401, error: "Unknown or revoked gateway credential." };
  const mod = await requireModule(g.orgId, "edi");
  if (mod.error) return { ok: false, status: 403, error: "EDI is not switched on for this organisation." };
  const limited = await rateLimit(`edi-gateway:${g.id}`, CALLS_PER_MINUTE, 60);
  if (!limited.ok) return { ok: false, status: 429, error: `Too many calls. Retry in ${limited.retryAfter} seconds.` };
  db.update(ediGateways).set({ lastUsedAt: new Date() }).where(eq(ediGateways.id, g.id)).catch(e => console.error("[edi-gateway] last_used_at not written", e));
  return { ok: true, orgId: g.orgId, gatewayId: g.id };
}

/* --------------------------- Credentials (admin) --------------------------- */

export async function listGateways(orgId: string) {
  return db.select({
    id: ediGateways.id, name: ediGateways.name, last4: ediGateways.tokenLast4,
    createdAt: ediGateways.createdAt, lastUsedAt: ediGateways.lastUsedAt, revokedAt: ediGateways.revokedAt,
  }).from(ediGateways).where(eq(ediGateways.orgId, orgId)).orderBy(desc(ediGateways.createdAt));
}

/** The only moment the secret exists in the clear: it is returned here once and never stored. */
export async function createGateway(orgId: string, name: unknown, actorId: string | null) {
  const nameErr = gatewayNameError(name);
  if (nameErr) throw new EdiError(nameErr);
  const [n] = await db.select({ n: sql<number>`count(*)::int` }).from(ediGateways).where(and(eq(ediGateways.orgId, orgId), isNull(ediGateways.revokedAt)));
  if (Number(n?.n ?? 0) >= MAX_ACTIVE_GATEWAYS) throw new EdiError(`At most ${MAX_ACTIVE_GATEWAYS} active gateway credentials. Revoke one first.`, 409);
  const t = newGatewayToken();
  const [row] = await db.insert(ediGateways).values({ orgId, name: String(name).trim(), tokenHash: t.hash, tokenLast4: t.last4, createdBy: actorId })
    .returning({ id: ediGateways.id, name: ediGateways.name, createdAt: ediGateways.createdAt });
  logEvent({ orgId, eventType: "edi_gateway_created", actorId, meta: { gatewayId: row.id, name: row.name } })
    .catch(e => console.error("[audit] edi_gateway_created failed:", e));
  return { ...row, last4: t.last4, token: t.token };
}

export async function revokeGateway(orgId: string, id: string, actorId: string | null) {
  const r = await db.update(ediGateways).set({ revokedAt: new Date() })
    .where(and(eq(ediGateways.id, id), eq(ediGateways.orgId, orgId), isNull(ediGateways.revokedAt))).returning({ id: ediGateways.id });
  if (!r.length) throw new EdiError("Gateway credential not found, or already revoked.", 404);
  logEvent({ orgId, eventType: "edi_gateway_revoked", actorId, meta: { gatewayId: id } }).catch(e => console.error("[audit] edi_gateway_revoked failed:", e));
  return { id, revoked: true };
}

/* ---------------------------------- Inbound --------------------------------- */

/** A file a partner sent, handed over by the gateway. A file name is only a label: path characters are dropped. */
export async function receiveFromGateway(orgId: string, content: unknown, fileName: unknown) {
  if (typeof content !== "string") throw new EdiError("content must be the file's text.");
  const name = String(fileName ?? "").replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 128);
  return receiveEdiFile(orgId, content, name, null);
}

/* ---------------------------------- Outbound -------------------------------- */

/**
 * Take the files that are ready to go, for partners delivered by a gateway. ONE statement does the claiming (the
 * same technique as control numbers: neon-http has no transactions), so two gateways polling at once can never both
 * receive the same file. A claim that was never answered goes stale after 10 minutes and may be taken again; a file
 * that has been offered 5 times is left for a person, with the last error on it.
 */
export async function claimOutbound(orgId: string, limit: number) {
  const n = Math.min(Math.max(Math.trunc(limit) || 10, 1), 25);
  const r: any = await db.execute(sql`
    update edi_messages m set claimed_at = now(), delivery_attempts = m.delivery_attempts + 1
    where m.org_id = ${orgId} and m.id in (
      select x.id from edi_messages x join edi_partners p on p.id = x.partner_id
      where x.org_id = ${orgId} and p.org_id = ${orgId}
        and x.direction = 'out' and x.status = 'generated'
        and p.enabled and p.transport <> 'manual' and p.gateway_ref is not null
        and x.delivery_attempts < ${MAX_DELIVERY_ATTEMPTS}
        and (x.claimed_at is null or x.claimed_at < now() - make_interval(mins => ${CLAIM_STALE_MINUTES}))
      order by x.created_at asc limit ${n}
      for update of x skip locked)
    returning m.id, m.partner_id, m.doc_type, m.file_name, m.payload, m.payload_sha256, m.interchange_no, m.test, m.delivery_attempts`);
  const rows: any[] = r.rows ?? r;
  if (!rows.length) return [];
  const partners = await db.select({ id: ediPartners.id, gatewayRef: ediPartners.gatewayRef, transport: ediPartners.transport })
    .from(ediPartners).where(and(eq(ediPartners.orgId, orgId), inArray(ediPartners.id, rows.map(x => x.partner_id))));
  const byId = new Map(partners.map(p => [p.id, p]));
  return rows.map(x => ({
    id: String(x.id), docType: String(x.doc_type), fileName: String(x.file_name), payload: String(x.payload),
    sha256: String(x.payload_sha256), interchangeNo: Number(x.interchange_no), test: Boolean(x.test), attempt: Number(x.delivery_attempts),
    partner: { gatewayRef: byId.get(x.partner_id)?.gatewayRef ?? null, transport: byId.get(x.partner_id)?.transport ?? "manual" },
  }));
}

/**
 * The gateway says how a claimed file went. Delivered → marked sent (a person's "Mark sent" does the same). Failed →
 * the claim is released with the reason kept, so the next poll offers it again until the attempts run out. Only a
 * file this gateway's organisation owns and that was actually handed out can be reported on.
 */
export async function reportDelivery(orgId: string, id: string, input: { delivered?: unknown; detail?: unknown; attempt?: unknown }) {
  if (typeof input.delivered !== "boolean") throw new EdiError("delivered must be true or false.");
  if (!UUID.test(id)) throw new EdiError("EDI file not found.", 404);
  const [m] = await db.select().from(ediMessages).where(and(eq(ediMessages.id, id), eq(ediMessages.orgId, orgId), eq(ediMessages.direction, "out"))).limit(1);
  if (!m) throw new EdiError("EDI file not found.", 404);
  const detail = typeof input.detail === "string" ? input.detail.replace(/[\x00-\x1f\x7f]/g, " ").trim().slice(0, 500) : "";
  if (input.delivered) {
    if (m.status === "sent") return { id, status: "sent" as const, already: true };
    if (m.status === "void") throw new EdiError("This file was voided and must not be sent.", 409);
    if (!m.claimedAt) throw new EdiError("This file was never handed to a gateway, so it cannot be reported delivered.", 409);
    try { await markMessageSent(orgId, id, null); }
    catch (e) { if (e instanceof EdiError && e.status === 409) return { id, status: "sent" as const, already: true }; throw e; }
    await db.update(ediMessages).set({ deliveryError: null }).where(and(eq(ediMessages.id, id), eq(ediMessages.orgId, orgId)));
    return { id, status: "sent" as const, already: false };
  }
  if (m.status !== "generated") throw new EdiError(`This file is ${m.status}; there is nothing to retry.`, 409);
  // A failure may only release the claim it was made against: the attempt number the claim handed out. A gateway
  // that stalled, was overtaken after the stale window, and only then reports a failure must not free the NEW
  // holder's claim (that would hand the file out a third time).
  const attempt = Number(input.attempt);
  if (!Number.isInteger(attempt) || attempt < 1) throw new EdiError("attempt must be the attempt number the claim gave you.");
  const [row] = await db.update(ediMessages).set({ claimedAt: null, deliveryError: detail || "Delivery failed." })
    .where(and(eq(ediMessages.id, id), eq(ediMessages.orgId, orgId), eq(ediMessages.status, "generated"),
      eq(ediMessages.deliveryAttempts, attempt), sql`${ediMessages.claimedAt} is not null`))
    .returning({ attempts: ediMessages.deliveryAttempts });
  if (!row) return { id, status: "generated" as const, stale: true as const };
  return { id, status: "generated" as const, attempts: row.attempts, willRetry: row.attempts < MAX_DELIVERY_ATTEMPTS };
}
