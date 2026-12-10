// Pure helpers for the EDI gateway courier. No network, no filesystem writes here,
// so the rules that keep one organisation's files away from another's are testable.

const SEGMENT = /^[A-Za-z0-9._-]{1,64}$/;
const MAX_FILE_BYTES = 2 * 1024 * 1024;

/** A directory name taken from config or a partner reference. Anything else is refused. */
export function safeSegment(value) {
  if (typeof value !== "string" || !SEGMENT.test(value) || value === "." || value === "..") return null;
  return value;
}

/** A file name from the app, reduced to a plain name (no path, no control characters). */
export function safeFileName(value) {
  const base = String(value ?? "").split(/[\\/]/).pop() ?? "";
  const cleaned = base.replace(/[^A-Za-z0-9._-]/g, "_").replace(/^\.+/, "_").slice(0, 120);
  return cleaned || "file.x12";
}

/**
 * An SFTP server's host key fingerprint as lowercase hex (what the SSH library hands the verifier).
 * Accepts OpenSSH's "SHA256:<base64>" form (what `ssh-keygen -lf` prints) or 64 hex digits. Anything else is null.
 */
export function normaliseHostKey(value) {
  const v = String(value ?? "").trim();
  if (/^[0-9a-fA-F]{64}$/.test(v)) return v.toLowerCase();
  const m = /^SHA256:([A-Za-z0-9+/]{43})=?$/.exec(v);
  if (!m) return null;
  return Buffer.from(m[1], "base64").toString("hex");
}

/** Validate courier.json. Throws with the first problem found. */
export function parseConfig(raw) {
  const cfg = typeof raw === "string" ? JSON.parse(raw) : raw;
  if (!cfg || typeof cfg !== "object") throw new Error("Config must be an object.");
  if (!Array.isArray(cfg.tenants) || cfg.tenants.length === 0) throw new Error("Config needs at least one tenant.");
  const seen = new Set();
  const as2Ids = new Set(); // across every tenant: one OpenAS2 outbox folder per partner AS2 ID
  const tenants = cfg.tenants.map((t) => {
    const name = safeSegment(t?.name);
    if (!name) throw new Error("Tenant name must be letters, digits, dot, dash or underscore.");
    if (seen.has(name)) throw new Error(`Tenant "${name}" is listed twice.`);
    seen.add(name);
    let base;
    try { base = new URL(t.baseUrl); } catch { throw new Error(`Tenant "${name}": baseUrl is not a URL.`); }
    if (base.protocol !== "https:") throw new Error(`Tenant "${name}": baseUrl must be https.`);
    if (typeof t.tokenEnv !== "string" || !/^[A-Z][A-Z0-9_]*$/.test(t.tokenEnv)) {
      throw new Error(`Tenant "${name}": tokenEnv must name an environment variable.`);
    }
    const partners = {};
    for (const [ref, p] of Object.entries(t.partners ?? {})) {
      if (!safeSegment(ref)) throw new Error(`Tenant "${name}": partner reference "${ref}" is not allowed.`);
      if (p?.transport === "sftp") {
        if (!p.host || !p.username || !p.remoteDir) throw new Error(`Partner "${ref}": sftp needs host, username, remoteDir.`);
        if (!p.privateKeyPath && !p.passwordEnv) throw new Error(`Partner "${ref}": sftp needs privateKeyPath or passwordEnv.`);
        // Without a pinned host key anyone who can answer on that address could receive the file and the login.
        if (!normaliseHostKey(p.hostKey)) throw new Error(`Partner "${ref}": sftp needs hostKey, the server's SHA256 fingerprint (as "SHA256:..." from ssh-keygen -lf, or 64 hex digits).`);
      } else if (p?.transport === "as2") {
        // OpenAS2 names its folders after the two AS2 IDs, so both must be plain names too.
        if (!safeSegment(p.as2Id) || !safeSegment(p.ownAs2Id)) throw new Error(`Partner "${ref}": as2 needs as2Id (theirs) and ownAs2Id (ours), as plain names.`);
        if (as2Ids.has(p.as2Id)) throw new Error(`AS2 ID "${p.as2Id}" is used by two partners; OpenAS2 keeps one outbox per partner ID.`);
        as2Ids.add(p.as2Id);
      } else {
        throw new Error(`Partner "${ref}": transport must be sftp or as2.`);
      }
      partners[ref] = p;
    }
    return { name, baseUrl: base.origin, tokenEnv: t.tokenEnv, partners };
  });
  return {
    tenants,
    dataDir: typeof cfg.dataDir === "string" && cfg.dataDir ? cfg.dataDir : "/data",
    as2Dir: typeof cfg.as2Dir === "string" && cfg.as2Dir ? cfg.as2Dir : "/openas2-data", // OpenAS2's data folder
    pollSeconds: Math.min(Math.max(Number(cfg.pollSeconds) || 30, 5), 600),
    as2WaitSeconds: Math.min(Math.max(Number(cfg.as2WaitSeconds) || 150, 10), 480),
  };
}

/** What to do with an inbound upload answer. Only a definite refusal is final. */
export function inboundOutcome(status) {
  if (status >= 200 && status < 300) return "done";
  if (status === 429 || status >= 500 || status === 401 || status === 403) return "retry";
  return "rejected";
}

export function fileTooBig(bytes) {
  return bytes > MAX_FILE_BYTES;
}

/** Whole days from `now` until a certificate's "valid to" text (what Node's TLS socket reports), or null if unreadable. */
export function daysUntil(validTo, now = new Date()) {
  const t = Date.parse(String(validTo ?? ""));
  return Number.isFinite(t) ? Math.floor((t - now.getTime()) / 86_400_000) : null;
}

/** Percentage of a filesystem that is free, from statfs blocks (available to us / total), one decimal; null if unusable. */
export function freePercent(availableBlocks, totalBlocks) {
  const a = Number(availableBlocks), t = Number(totalBlocks);
  if (!Number.isFinite(a) || !Number.isFinite(t) || t <= 0 || a < 0) return null;
  return Math.round(Math.min(100, (a / t) * 100) * 10) / 10;
}

/** Hours since a backup marker was last written, one decimal; null when there is no marker. */
export function ageHours(modifiedMs, now = Date.now()) {
  return Number.isFinite(modifiedMs) ? Math.max(0, Math.round(((now - modifiedMs) / 3_600_000) * 10) / 10) : null;
}
