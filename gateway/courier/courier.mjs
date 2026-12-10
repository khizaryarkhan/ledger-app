// EDI gateway courier. Runs on the gateway server beside SFTPGo and OpenAS2.
// It carries files and nothing else: the app owns partners, control numbers and translation.
//
//   outbound: asks the app for files ready to send, delivers each by SFTP or hands it to OpenAS2,
//             and reports the result with the attempt number the claim gave it.
//   inbound : files that partners pushed into <dataDir>/inbound/<tenant>/<partner>/ are posted to the app.
//
// One credential per tenant (organisation). A file is only ever handled under the tenant whose
// credential fetched or received it.

import { mkdir, readdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileTooBig, inboundOutcome, parseConfig, safeFileName, safeSegment } from "./lib.mjs";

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
  });
  try {
    const remote = `${p.remoteDir.replace(/\/+$/, "")}/${safeFileName(item.fileName)}`;
    await sftp.put(Buffer.from(item.payload, "utf8"), remote);
  } finally {
    await sftp.end().catch(() => {});
  }
}

// OpenAS2 picks files up from a per-partner outbox and moves them to "sent" once the partner's
// receipt (MDN) says it arrived, or to "error". We hand the file over and wait for that answer.
async function deliverAs2(tenant, ref, item) {
  const base = path.join(cfg.dataDir, "as2", tenant.name, ref);
  const name = `${item.id}-${safeFileName(item.fileName)}`;
  await mkdir(path.join(base, "outbox"), { recursive: true });
  await writeFile(path.join(base, "outbox", name + ".tmp"), item.payload, "utf8");
  await rename(path.join(base, "outbox", name + ".tmp"), path.join(base, "outbox", name));
  const until = Date.now() + cfg.as2WaitSeconds * 1000;
  while (Date.now() < until) {
    if (await exists(path.join(base, "sent", name))) return;
    if (await exists(path.join(base, "error", name))) throw new Error("AS2 partner did not accept the file.");
    await sleep(3000);
  }
  throw new Error("No receipt from the AS2 partner yet.");
}

const exists = (p) => stat(p).then(() => true, () => false);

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
      else await deliverAs2(tenant, ref, item);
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
  const root = path.join(cfg.dataDir, "inbound", tenant.name);
  let refs = [];
  try { refs = await readdir(root); } catch { return; }
  for (const ref of refs) {
    if (!safeSegment(ref) || ["processed", "rejected"].includes(ref)) continue;
    const dir = path.join(root, ref);
    let names = [];
    try { names = await readdir(dir, { withFileTypes: true }); } catch { continue; }
    for (const ent of names) {
      if (!ent.isFile()) continue;
      const file = path.join(dir, ent.name);
      const st = await stat(file);
      if (Date.now() - st.mtimeMs < 3000) continue; // still being written
      const settle = async (folder, note) => {
        await mkdir(path.join(cfg.dataDir, "inbound-done", tenant.name, folder, ref), { recursive: true });
        await rename(file, path.join(cfg.dataDir, "inbound-done", tenant.name, folder, ref, `${Date.now()}-${safeFileName(ent.name)}`));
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

// --- loop -------------------------------------------------------------------------------

let stopping = false;
for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => { stopping = true; });
log("info", "courier started", { tenants: cfg.tenants.map((t) => t.name) });
while (!stopping) {
  for (const tenant of cfg.tenants) {
    await outboundCycle(tenant).catch((e) => log("error", "outbound cycle", { tenant: tenant.name, detail: String(e?.message || e) }));
    await inboundCycle(tenant).catch((e) => log("error", "inbound cycle", { tenant: tenant.name, detail: String(e?.message || e) }));
  }
  await sleep(cfg.pollSeconds * 1000);
}
