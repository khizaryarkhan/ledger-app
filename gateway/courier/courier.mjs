// EDI gateway courier. Runs on the gateway server beside SFTPGo and OpenAS2.
// It carries files and nothing else: the app owns partners, control numbers and translation.
//
//   outbound: asks the app for files ready to send, delivers each by SFTP or hands it to OpenAS2,
//             and reports the result with the attempt number the claim gave it.
//   inbound : files that partners pushed into <dataDir>/inbound/<tenant>/<partner>/ are posted to the app.
//
// One credential per tenant (organisation). A file is only ever handled under the tenant whose
// credential fetched or received it.

import { copyFile, mkdir, readdir, readFile, rename, rm, stat, statfs, writeFile } from "node:fs/promises";
import tls from "node:tls";
import path from "node:path";
import { ageHours, daysUntil, fileTooBig, freePercent, inboundOutcome, normaliseHostKey, parseConfig, safeFileName, safeSegment } from "./lib.mjs";

const log = (level, msg, extra = {}) =>
  process.stdout.write(JSON.stringify({ t: new Date().toISOString(), level, msg, ...extra }) + "\n");

const cfg = parseConfig(await readFile(process.env.COURIER_CONFIG || "/config/courier.json", "utf8"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(tenant, method, route, body) {
  const token = process.env[tenant.tokenEnv];
  if (!token) throw new Error(`Environment variable ${tenant.tokenEnv} is not set.`);
  const res = await fetch(`${tenant.baseUrl}/api/public/edi-gateway/${route}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(30_000),
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* not json */ }
  return { status: res.status, json, text };
}

const report = (tenant, item, delivered, detail) =>
  api(tenant, "POST", `outbound/${encodeURIComponent(item.id)}`, { delivered, detail, attempt: item.attempt });

// --- outbound ---------------------------------------------------------------------------

async function deliverSftp(p, item) {
  const { default: Client } = await import("ssh2-sftp-client");
  const sftp = new Client();
  const key = p.privateKeyPath ? await readFile(p.privateKeyPath) : undefined;
  await sftp.connect({
    host: p.host, port: p.port || 22, username: p.username,
    privateKey: key, passphrase: p.passphraseEnv ? process.env[p.passphraseEnv] : undefined,
    password: p.passwordEnv ? process.env[p.passwordEnv] : undefined,
    readyTimeout: 20_000,
    // Refuse a server whose key is not the pinned one, before any credential or file is sent.
    hostHash: "sha256",
    hostVerifier: (hash) => String(hash).toLowerCase() === normaliseHostKey(p.hostKey),
  });
  try {
    const remote = `${p.remoteDir.replace(/\/+$/, "")}/${safeFileName(item.fileName)}`;
    await sftp.put(Buffer.from(item.payload, "utf8"), remote);
  } finally {
    await sftp.end().catch(() => {});
  }
}

// OpenAS2 polls <as2Dir>/outbox/<partner AS2 ID>/ and sends what it finds. It moves a file to <as2Dir>/sent/<id>/ once
// the partner's receipt (MDN) says it arrived, or to <as2Dir>/outbox/error/<date>/<id>/ if it failed. The file is written
// beside the outbox first and renamed in, so OpenAS2 never sees a half-written file.
async function deliverAs2(p, item) {
  const name = `${item.id}-${safeFileName(item.fileName)}`;
  const staging = path.join(cfg.as2Dir, "outbox-staging");
  const outbox = path.join(cfg.as2Dir, "outbox", p.as2Id);
  await mkdir(staging, { recursive: true });
  await mkdir(outbox, { recursive: true });
  await writeFile(path.join(staging, name), item.payload, "utf8");
  await rename(path.join(staging, name), path.join(outbox, name));
  const until = Date.now() + cfg.as2WaitSeconds * 1000;
  while (Date.now() < until) {
    if (await hasFileEndingWith(path.join(cfg.as2Dir, "sent", p.as2Id), name)) return;
    if (await inAs2ErrorFolder(p.as2Id, name)) throw new Error("AS2 partner did not accept the file.");
    await sleep(3000);
  }
  throw new Error("No receipt from the AS2 partner yet.");
}

// OpenAS2 renames what it moves ("<time>-<n>-<sender>_<receiver>_<original name>"); the original name is unique (it starts
// with the file's id), so a file whose name ends with it is ours.
async function hasFileEndingWith(dir, name) {
  try { return (await readdir(dir)).some((f) => f.endsWith(name)); } catch { return false; }
}

async function inAs2ErrorFolder(as2Id, name) {
  const root = path.join(cfg.as2Dir, "outbox", "error");
  let days = [];
  try { days = await readdir(root); } catch { return false; }
  for (const d of days) if (await hasFileEndingWith(path.join(root, d, as2Id), name)) return true;
  return false;
}

const exists = (p) => stat(p).then(() => true, () => false);

// Different volumes cannot be renamed across, so fall back to copy then delete.
async function moveFile(from, to) {
  try { await rename(from, to); } catch (e) {
    if (e?.code !== "EXDEV") throw e;
    await copyFile(from, to);
    await rm(from);
  }
}

async function outboundCycle(tenant) {
  const r = await api(tenant, "GET", "outbound?limit=10");
  log("info", "outbound poll", { tenant: tenant.name, status: r.status, files: r.json?.files?.length ?? 0 });
  if (r.status !== 200) return log("warn", "outbound poll refused", { tenant: tenant.name, status: r.status });
  for (const item of r.json?.files ?? []) {
    const ref = safeSegment(item.partner?.gatewayRef);
    const partner = ref ? tenant.partners[ref] : null;
    try {
      if (!partner) throw new Error(`No delivery settings for partner "${item.partner?.gatewayRef}" in courier.json.`);
      if (partner.transport !== item.partner.transport) throw new Error("Partner transport differs from courier.json.");
      if (partner.transport === "sftp") await deliverSftp(partner, item);
      else await deliverAs2(partner, item);
      await report(tenant, item, true);
      log("info", "delivered", { tenant: tenant.name, id: item.id, partner: ref });
    } catch (e) {
      const detail = String(e?.message || e).slice(0, 500);
      await report(tenant, item, false, detail).catch(() => {});
      log("warn", "delivery failed", { tenant: tenant.name, id: item.id, detail });
    }
  }
}

// --- inbound ----------------------------------------------------------------------------

async function inboundCycle(tenant) {
  // Where this tenant's partners leave files: SFTP pushes land in inbound/<tenant>/<partner reference>/,
  // AS2 messages in OpenAS2's <their id>-<our id>/inbox/.
  const root = path.join(cfg.dataDir, "inbound", tenant.name);
  const sources = new Map();
  try { for (const ref of await readdir(root)) if (safeSegment(ref)) sources.set(ref, path.join(root, ref)); } catch { /* none yet */ }
  for (const [ref, p] of Object.entries(tenant.partners)) {
    if (p.transport === "as2") sources.set(ref, path.join(cfg.as2Dir, `${p.as2Id}-${p.ownAs2Id}`, "inbox"));
  }
  for (const [ref, dir] of sources) {
    let names = [];
    try { names = await readdir(dir, { withFileTypes: true }); } catch { continue; }
    for (const ent of names) {
      if (!ent.isFile()) continue;
      const file = path.join(dir, ent.name);
      const st = await stat(file);
      if (Date.now() - st.mtimeMs < 3000) continue; // still being written
      const settle = async (folder, note) => {
        await mkdir(path.join(cfg.dataDir, "inbound-done", tenant.name, folder, ref), { recursive: true });
        await moveFile(file, path.join(cfg.dataDir, "inbound-done", tenant.name, folder, ref, `${Date.now()}-${safeFileName(ent.name)}`));
        if (note) log("warn", note, { tenant: tenant.name, partner: ref, file: ent.name });
      };
      if (fileTooBig(st.size)) { await settle("rejected", "file over 2 MB"); continue; }
      const content = await readFile(file, "utf8");
      const r = await api(tenant, "POST", "inbound", { fileName: ent.name, content }).catch(() => ({ status: 0 }));
      const outcome = inboundOutcome(r.status);
      if (outcome === "done") { await settle("processed"); log("info", "inbound accepted", { tenant: tenant.name, partner: ref, file: ent.name }); }
      else if (outcome === "rejected") await settle("rejected", `app refused file: ${String(r.json?.error || r.status)}`);
      // "retry": leave it where it is; the next cycle tries again.
    }
  }
}

// --- host status ------------------------------------------------------------------------
// The courier only MEASURES; the app judges (lib/edi/gateway-health.ts) and alerts. A gateway that is down cannot say so,
// which is why the app also watches how long it has been since the courier last called.

const STATUS_EVERY_MS = 5 * 60_000;
const BACKUP_MARKER = process.env.BACKUP_MARKER || "/backups/LAST_OK"; // touched by ops/backup.sh after a good backup

function certDaysLeft(host) {
  return new Promise((resolve) => {
    if (!host) return resolve(null);
    const sock = tls.connect({ host, port: 443, servername: host, timeout: 10_000 }, () => {
      const c = sock.getPeerCertificate();
      sock.end();
      resolve(daysUntil(c?.valid_to));
    });
    sock.on("error", () => resolve(null));
    sock.on("timeout", () => { sock.destroy(); resolve(null); });
  });
}

async function hostStatus() {
  const fsInfo = await statfs(cfg.dataDir).catch(() => null);
  const m = await stat(BACKUP_MARKER).catch(() => null);
  return {
    diskFreePct: fsInfo ? freePercent(fsInfo.bavail, fsInfo.blocks) : null,
    certDaysLeft: await certDaysLeft(process.env.GATEWAY_HOST),
    backupAgeHours: m ? ageHours(m.mtimeMs) : null,
  };
}

let lastStatusAt = 0;
async function reportStatus() {
  if (Date.now() - lastStatusAt < STATUS_EVERY_MS) return;
  lastStatusAt = Date.now();
  const s = await hostStatus();
  if (s.diskFreePct === null) return log("warn", "could not read disk space; status not sent");
  for (const tenant of cfg.tenants) {
    const r = await api(tenant, "POST", "status", s).catch((e) => ({ status: 0, text: String(e?.message || e) }));
    if (r.status !== 200) log("warn", "status report refused", { tenant: tenant.name, status: r.status });
  }
}

// --- loop -------------------------------------------------------------------------------

let stopping = false;
for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => { stopping = true; });
log("info", "courier started", { tenants: cfg.tenants.map((t) => t.name) });
while (!stopping) {
  for (const tenant of cfg.tenants) {
    await outboundCycle(tenant).catch((e) => log("error", "outbound cycle", { tenant: tenant.name, detail: String(e?.message || e) }));
    await inboundCycle(tenant).catch((e) => log("error", "inbound cycle", { tenant: tenant.name, detail: String(e?.message || e) }));
  }
  await reportStatus().catch((e) => log("warn", "status report failed", { detail: String(e?.message || e) }));
  await sleep(cfg.pollSeconds * 1000);
}
