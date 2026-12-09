/**
 * EDI gateway credentials (0153), the pure rules. Client-safe apart from node:crypto, which is server-side only.
 *
 * A gateway is the SFTP / AS2 server that carries files for an organisation. It proves who it is with ONE secret per
 * organisation, sent as `Authorization: Bearer egw_…`. The secret is 256 random bits, so only its SHA-256 is stored (a
 * hash of a high-entropy secret needs no salt, and it lets the credential be found with one indexed lookup). The
 * organisation is whatever the credential belongs to: nothing a request says can name a different one.
 */

import { createHash, randomBytes } from "node:crypto";

export const GATEWAY_TOKEN_PREFIX = "egw_";
/** 32 random bytes, base64url: 43 characters. */
const BODY_LENGTH = 43;
const BODY = /^[A-Za-z0-9_-]+$/;

export function hashGatewayToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** A new credential. The token is shown to the admin ONCE; only `hash` and `last4` are stored. */
export function newGatewayToken(): { token: string; hash: string; last4: string } {
  const token = GATEWAY_TOKEN_PREFIX + randomBytes(32).toString("base64url");
  return { token, hash: hashGatewayToken(token), last4: token.slice(-4) };
}

/** The token in an `Authorization` header, or null for anything that is not a well-formed gateway credential. */
export function gatewayTokenFrom(header: string | null | undefined): string | null {
  if (!header) return null;
  const m = /^Bearer ([^\s]+)$/.exec(header.trim());
  if (!m) return null;
  const t = m[1];
  if (!t.startsWith(GATEWAY_TOKEN_PREFIX)) return null;
  const body = t.slice(GATEWAY_TOKEN_PREFIX.length);
  return body.length === BODY_LENGTH && BODY.test(body) ? t : null;
}

/** Outbound delivery: a file is offered at most this many times, and a claim older than this may be taken again. */
export const MAX_DELIVERY_ATTEMPTS = 5;
export const CLAIM_STALE_MINUTES = 10;

/** What the admin may name a gateway: plain text, no control characters. */
export function gatewayNameError(name: unknown): string | null {
  const s = typeof name === "string" ? name.trim() : "";
  if (!s) return "Give the gateway a name.";
  if (s.length > 80) return "The gateway name may be at most 80 characters.";
  if (/[\x00-\x1f\x7f]/.test(s)) return "The gateway name may not contain control characters.";
  return null;
}
