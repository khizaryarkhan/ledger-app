/**
 * Is the EDI gateway healthy? Pure rules (no db, no clock): the watchdog job feeds them what it read.
 *
 * The gateway is one small server that carries every partner's files, so the failures that matter are the quiet ones:
 * the server or courier stops (nobody notices until a partner asks where the order is), the disk fills, the TLS
 * certificate runs out (partners' AS2 messages then fail), the nightly backup stops, or a file keeps failing until the
 * courier gives up on it. A server that is down cannot report that it is down, so "silent" is judged by the APP from
 * the last time the courier called it, not by the courier.
 */

import { createHash } from "node:crypto";

export const GATEWAY_SILENT_MINUTES = 15;
export const DISK_FREE_MIN_PCT = 15;
export const CERT_DAYS_MIN = 14;
export const BACKUP_MAX_AGE_HOURS = 30; // nightly, with a few hours of slack
/** A problem that is still there is repeated this often, not on every run of the watchdog. */
export const ALERT_REPEAT_HOURS = 6;
/** A status report older than this no longer says anything about the disk or the certificate. */
export const STATUS_STALE_MINUTES = 30;

export interface GatewayStatus {
  /** Percentage of the data disk that is free, 0..100. */
  diskFreePct: number;
  /** Days left on the TLS certificate the partners connect to, or null when the courier could not check. */
  certDaysLeft: number | null;
  /** Hours since the last good backup, or null when no backup has ever been recorded. */
  backupAgeHours: number | null;
}

export type GatewayProblemCode = "silent" | "disk_low" | "cert_expiring" | "cert_unchecked" | "backup_stale" | "files_stuck";
export interface GatewayProblem { code: GatewayProblemCode; message: string }

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** A status the courier posted. It is untrusted input: anything that is not a plain, bounded number is refused. */
export function parseGatewayStatus(body: unknown): GatewayStatus | null {
  if (!body || typeof body !== "object") return null;
  const b = body as Record<string, unknown>;
  const disk = b.diskFreePct;
  if (!finite(disk) || disk < 0 || disk > 100) return null;
  const certRaw = b.certDaysLeft;
  const cert: number | null = certRaw === null || certRaw === undefined ? null : (finite(certRaw) ? certRaw : NaN);
  if (cert !== null && (Number.isNaN(cert) || cert < -3650 || cert > 3650)) return null;
  const backupRaw = b.backupAgeHours;
  const backup: number | null = backupRaw === null || backupRaw === undefined ? null : (finite(backupRaw) ? backupRaw : NaN);
  if (backup !== null && (Number.isNaN(backup) || backup < 0 || backup > 24 * 3650)) return null;
  return { diskFreePct: Math.round(disk * 10) / 10, certDaysLeft: cert === null ? null : Math.floor(cert), backupAgeHours: backup === null ? null : Math.round(backup * 10) / 10 };
}

export interface GatewayFacts {
  lastUsedAt: Date | null;
  status: GatewayStatus | null;
  statusAt: Date | null;
  /** Outbound files the courier has given up on (offered the maximum number of times). */
  stuckFiles: number;
}

const minutesBetween = (a: Date, b: Date) => (a.getTime() - b.getTime()) / 60_000;

/** Everything wrong with one gateway right now. An empty list is a healthy gateway. */
export function assessGateway(f: GatewayFacts, now: Date): GatewayProblem[] {
  const out: GatewayProblem[] = [];
  // A credential that has never been used is a gateway still being set up, not one that went quiet.
  if (f.lastUsedAt) {
    const quiet = minutesBetween(now, f.lastUsedAt);
    if (quiet > GATEWAY_SILENT_MINUTES) out.push({ code: "silent", message: `The gateway has not contacted the app for ${Math.round(quiet)} minutes. The server or its courier may be down; no partner files are moving.` });
  }
  if (f.stuckFiles > 0) out.push({ code: "files_stuck", message: `${f.stuckFiles} outbound file${f.stuckFiles === 1 ? " is" : "s are"} waiting for a person: the gateway tried the maximum number of times and could not deliver.` });
  // Host measurements are judged only while they are fresh; a silent gateway is already reported above.
  const fresh = f.status && f.statusAt && minutesBetween(now, f.statusAt) <= STATUS_STALE_MINUTES;
  if (f.status && fresh) {
    if (f.status.diskFreePct < DISK_FREE_MIN_PCT) out.push({ code: "disk_low", message: `The gateway's disk is ${f.status.diskFreePct}% free (alert below ${DISK_FREE_MIN_PCT}%). It stores every file and backup.` });
    if (f.status.certDaysLeft === null) out.push({ code: "cert_unchecked", message: "The gateway could not check its TLS certificate, so an expiry would go unnoticed." });
    else if (f.status.certDaysLeft < CERT_DAYS_MIN) out.push({ code: "cert_expiring", message: f.status.certDaysLeft < 0 ? "The gateway's TLS certificate has expired: partners' AS2 messages will fail." : `The gateway's TLS certificate expires in ${f.status.certDaysLeft} days; it should renew itself, so something is wrong.` });
    if (f.status.backupAgeHours === null) out.push({ code: "backup_stale", message: "No backup of the gateway has ever been recorded." });
    else if (f.status.backupAgeHours > BACKUP_MAX_AGE_HOURS) out.push({ code: "backup_stale", message: `The last good backup of the gateway is ${Math.round(f.status.backupAgeHours)} hours old (expected nightly).` });
  }
  return out;
}

/**
 * A stable id for "this problem, in this window": the notification table is idempotent per (user, kind, source), so
 * the same problem raised by two runs inside the window is one notification, and a problem that persists is raised
 * again once per ALERT_REPEAT_HOURS. Formatted as a UUID because source ids are uuids.
 */
export function alertSourceId(gatewayId: string, problems: readonly GatewayProblem[], now: Date): string {
  const window = Math.floor(now.getTime() / (ALERT_REPEAT_HOURS * 3_600_000));
  const key = problems.map((p) => p.code).sort().join(",");
  const h = createHash("sha256").update(`${gatewayId}|${key}|${window}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}
