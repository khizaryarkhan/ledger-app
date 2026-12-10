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

/** Validate courier.json. Throws with the first problem found. */
export function parseConfig(raw) {
  const cfg = typeof raw === "string" ? JSON.parse(raw) : raw;
  if (!cfg || typeof cfg !== "object") throw new Error("Config must be an object.");
  if (!Array.isArray(cfg.tenants) || cfg.tenants.length === 0) throw new Error("Config needs at least one tenant.");
  const seen = new Set();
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
      } else if (p?.transport !== "as2") {
        throw new Error(`Partner "${ref}": transport must be sftp or as2.`);
      }
      partners[ref] = p;
    }
    return { name, baseUrl: base.origin, tokenEnv: t.tokenEnv, partners };
  });
  return {
    tenants,
    dataDir: typeof cfg.dataDir === "string" && cfg.dataDir ? cfg.dataDir : "/data",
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
