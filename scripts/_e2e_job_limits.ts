/**
 * Dev database only, against the app on localhost:3000. One temporary user per dye house job, "Their job only": what each job needs answers, and
 * what belongs to somebody else is refused. People with several jobs (lab+buyer) are checked the same way. Changes are sent with an empty body or an id that does not exist, so nothing is ever written.
 *   npx tsx scripts/_e2e_job_limits.ts            run everything and clean up
 *   npx tsx scripts/_e2e_job_limits.ts only=lab,buyer   just these jobs, which is quicker
 *   npx tsx scripts/_e2e_job_limits.ts keep <pw>  set up only, so a person can sign in as <job>@job-limits.test
 *   npx tsx scripts/_e2e_job_limits.ts clean      put everything back
 */
import { loadEnvConfig } from "@next/env"; loadEnvConfig(process.cwd(), true);   // read exactly as the app on localhost reads it
import { existsSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const BASE = "http://localhost:3000", KEEP = join(tmpdir(), "job-limits-org.json"), DOMAIN = "job-limits.test", NONE = "00000000-0000-4000-8000-000000000000";
let failed = 0;
const check = (what: string, ok: boolean) => { if (!ok) { failed++; console.log(`FAIL ${what}`); } };
const JOBS = ["store", "planner", "lab", "buyer", "kitchen", "machine", "dyemaster", "finishing", "quality", "dispatch", "accounts"] as const;
const COMBOS = ["store+kitchen", "lab+buyer", "dispatch+accounts", "planner+quality"];
type Job = (typeof JOBS)[number];
const partsOf = (who: string) => who.split("+") as Job[], anyOf = (by: Job[], who: string) => partsOf(who).some(j => by.includes(j));
const S = "/api/customer-stock", P = "/api/production", I = "/api/inventory";
/** What each job's screens load. */
const READS: Record<(typeof JOBS)[number], string[]> = {
  store: [S, `${S}/samples`, `${S}/orders`, `${S}/dye-lots`, `${S}/rework`, `${S}/receiving-options`, `${S}/rework/reasons`, `${S}/testing-reports`, `${I}/items?customerMaterial=only`, `${I}/po-open`, `${I}/receiving`, `${I}/expected-deliveries`, `${I}/adjustments`, `${I}/lots`, `${I}/materials/lists`, "/api/customers", "/api/parties/suppliers", "/api/accounting/tax-rates"],
  planner: [`${P}/late?today=2026-12-30&tz=0`, `${S}/jobs`, `${S}/orders`, `${S}/dye-lots`, `${S}/rework`, `${S}/on-time`, `${S}/receiving-options`, `${S}/routes`, `${P}/batches`, `${P}/schedule`, `${P}/work-centres`, `${P}/formulas`, "/api/customers", `${I}/items`],
  lab: [`${S}/samples`, `${S}/colour-approvals`, `${S}/colour-memory?colour=navy&depth=dark`, `${S}/orders`, `${S}/jobs`, `${S}/dye-lots`, `${S}/receiving-options`, `${P}/formulas`, `${I}/items`, "/api/customers", `${I}/materials/lists`],
  buyer: ["/api/trade-documents/purchase-orders", "/api/parties/suppliers", "/api/payables/suppliers", `${I}/receiving`, `${I}/po-open`, `${I}/items`, `${I}/supplier-skus`, "/api/accounting/tax-rates"],
  kitchen: [`${P}/batches`, `${P}/formulas`], machine: [`${P}/batches`, `${P}/schedule`, `${P}/work-centres`],
  dyemaster: [`${P}/batches`, `${P}/formulas`, `${S}/jobs`], finishing: [`${P}/batches`, `${S}/jobs`],
  quality: [`${P}/batches`, `${S}/jobs`, `${S}/testing-reports`, `${S}/test-limits`, `${P}/load-reports?from=2026-01-01&to=2026-01-31`, `${P}/batches/loss`],
  dispatch: [`${S}/deliveries`, `${S}/deliveries/available`, `${S}/jobs`, `${S}/statement`, `${S}/wip`, `${S}/on-time`, "/api/customers"],
  accounts: [`${S}/deliveries`, `${S}/claims`, `${S}/rates`, "/api/invoices", "/api/customers", "/api/accounting/tax-rates", "/api/accounting/tax-codes"],
};
const WRITES: [string, string, (typeof JOBS)[number][]][] = [
  ["POST", S, ["store"]], ["POST", `${S}/rework`, ["store"]], ["POST", `${I}/adjustments`, ["store"]], ["POST", `${I}/receiving`, ["store", "buyer"]],
  ["POST", `${S}/samples`, ["store", "lab"]], ["POST", `${S}/samples/${NONE}/tests`, ["lab"]], ["PATCH", `${S}/lab-dips/${NONE}`, ["lab"]], ["POST", `${P}/formulas`, ["lab"]],
  ["POST", `${S}/orders`, ["planner"]], ["POST", `${S}/dye-lots`, ["planner"]], ["POST", `${S}/dye-lots/${NONE}/batches`, ["planner"]], ["DELETE", `${S}/dye-lots/${NONE}`, ["planner"]],
  ["PUT", `${P}/batches/${NONE}/ingredients`, ["kitchen", "dyemaster"]], ["POST", `${P}/batches/${NONE}/preflight`, ["machine"]], ["POST", `${P}/batches/${NONE}/checks`, ["quality"]],
  ["POST", `${S}/testing-reports`, ["quality"]], ["POST", `${S}/deliveries`, ["dispatch"]], ["POST", "/api/trade-documents/purchase-orders", ["buyer"]], ["POST", "/api/parties/suppliers", ["buyer", "accounts"]], ["POST", `${I}/supplier-skus`, ["buyer"]], ["POST", `${I}/receiving/bill`, ["accounts"]],
  ["POST", "/api/communications", ["accounts"]],
];
/** Lists that belong to some jobs only, also to read. */
const OWN_LISTS: [string, Job[]][] = [
  [`${P}/late?today=2026-12-30&tz=0`, ["planner"]],
  [`${S}/windows`, ["planner", "lab", "dispatch"]],
  [`${S}/colour-memory?colour=navy&depth=dark`, ["lab"]],
  [`${S}/setup`, []], [`${P}/dyehouse`, []], [`${P}/margin`, ["accounts"]], [`${S}/deliveries`, ["dispatch", "accounts"]], [`${S}/deliveries/available`, ["dispatch", "accounts"]], [`${S}/statement`, ["dispatch", "accounts"]], [`${S}/wip`, ["dispatch", "accounts"]],
  [`${S}/on-time`, ["planner", "dispatch"]], [`${S}/test-limits`, ["quality"]], [`${P}/load-reports`, ["quality"]], [`${P}/batches/loss`, ["planner", "dyemaster", "quality"]],
];
/** Routes that hold two jobs' actions. */
const SPLIT: [string, string, unknown, (typeof JOBS)[number][]][] = [
  ["PATCH", `${P}/batches/${NONE}`, { status: "Running" }, ["machine"]], ["PATCH", `${P}/batches/${NONE}`, { status: "Cancelled" }, ["planner"]],
  ["POST", `${P}/batches/${NONE}/finishing`, { action: "drain" }, ["dyemaster"]], ["POST", `${P}/batches/${NONE}/finishing`, { action: "step" }, ["finishing"]],
  ["PATCH", `${S}/dye-lots/${NONE}`, { labDip: "pending" }, ["lab"]], ["PATCH", `${S}/dye-lots/${NONE}`, { labDip: "pending", dyeLotNo: "X" }, ["planner"]],
  ["PATCH", `${S}/orders/${NONE}`, { colourId: NONE, labDip: "pending" }, ["lab"]], ["PATCH", `${S}/orders/${NONE}`, { status: "Closed" }, ["planner"]],
];

async function main() {
  const { db } = await import("../db"); const { orgRoles, organisations, resources, userOrganisations, users } = await import("../db/schema");
  const { and, eq, inArray, like } = await import("drizzle-orm"); const { resolveAccess } = await import("../lib/dyeing/job-access-server");
  const { SUITE_MODULES } = await import("../lib/org-product"); const { signAccessToken } = await import("../lib/mobile-auth"); const bcrypt = (await import("bcryptjs")).default;
  if (!/ep-ancient-math/.test(process.env.DATABASE_URL ?? "")) throw new Error("Dev database only");
  const mode = process.argv[2], only = mode?.startsWith("only=") ? mode.slice(5).split(",") : null;

  async function clean() {
    if (!existsSync(KEEP)) return;
    const was = JSON.parse(readFileSync(KEEP, "utf8"));
    const mine = (await db.select({ id: users.id }).from(users).where(like(users.email, `%@${DOMAIN}`))).map(u => u.id);
    if (mine.length) {
      await db.delete(resources).where(and(eq(resources.orgId, was.id), inArray(resources.userId, mine)));
      await db.delete(userOrganisations).where(inArray(userOrganisations.userId, mine));
      await db.delete(users).where(inArray(users.id, mine));
    }
    const now = (await db.select({ id: orgRoles.id }).from(orgRoles).where(eq(orgRoles.orgId, was.id))).map(r => r.id).filter(id => !was.roles.includes(id));
    if (now.length) await db.delete(orgRoles).where(inArray(orgRoles.id, now));
    await db.update(organisations).set({ enabledModules: was.modules, dyehouseEdition: was.edition }).where(eq(organisations.id, was.id));
    rmSync(KEEP); console.log(`cleaned up ${mine.length} users, ${now.length} roles`);
  }
  if (mode === "clean") { await clean(); process.exit(0); }
  await clean();
  const [org] = await db.select().from(organisations).where(like(organisations.name, "QA%"));
  const roles = (await db.select({ id: orgRoles.id }).from(orgRoles).where(eq(orgRoles.orgId, org.id))).map(r => r.id);
  writeFileSync(KEEP, JSON.stringify({ id: org.id, modules: org.enabledModules, edition: org.dyehouseEdition, roles }));
  try {
    await db.update(organisations).set({ enabledModules: [...SUITE_MODULES], dyehouseEdition: true }).where(eq(organisations.id, org.id));
    const hash = await bcrypt.hash(mode === "keep" ? process.argv[3] : crypto.randomUUID(), 10);
    const who = new Map<string, string>();
    for (const job of [...JOBS, ...COMBOS]) {
      const a = await resolveAccess(org.id, "job", partsOf(job)) as { role: string; roleId: string };
      const [u] = await db.insert(users).values({ name: `Test ${job}`, email: `${job}@${DOMAIN}`, passwordHash: hash, role: "company_user", orgId: org.id, status: "Active" } as any).returning({ id: users.id });
      await db.insert(userOrganisations).values({ userId: u.id, orgId: org.id, role: a.role, roleId: a.roleId, workRole: job } as any);
      who.set(job, u.id);
    }
    if (mode === "keep") { console.log("ready"); process.exit(0); }
    const call = async (job: string, method: string, path: string, body?: unknown) => {
      const token = await signAccessToken({ sub: who.get(job)!, orgId: org.id, role: "company_user", repId: null, email: `${job}@${DOMAIN}` });
      const r = await fetch(BASE + path, { method, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: method === "GET" ? undefined : JSON.stringify(body ?? { itemId: NONE }) });
      return { status: r.status, body: await r.json().catch(() => null) };
    };
    await call("lab", "GET", `${S}/my-work`);   // the first request compiles
    await Promise.all([...JOBS, ...COMBOS].filter(j => !only || only.includes(j)).map(async job => {
      const settings = await call(job, "GET", "/api/org/settings"); if (settings.status === 401) throw new Error("The app does not accept the test sign-in"); check(`${job} settings name the job`, settings.body?.lockedJobs?.join("+") === job);
      const work = await call(job, "GET", `${S}/my-work?today=2026-12-30&tz=0`); check(`${job} my work ${work.status}`, work.status === 200);
      const todo: (() => Promise<void>)[] = [];
      for (const p of partsOf(job).flatMap(j => READS[j])) todo.push(async () => { const r = await call(job, "GET", p); check(`${job} reads ${p}: ${r.status} ${r.body?.error ?? ""}`, r.status !== 403 && r.status < 500); });
      if (!partsOf(job).includes("accounts")) for (const p of ["/api/invoices", "/api/communications", `${S}/rates`, `${S}/claims`, "/api/search?q=a", "/api/org/users", "/api/mobile/receivables/invoices?filter=all", `${S}/r%61tes`, "/api/%69nvoices", `/api/customers/${NONE}`, "/api/ledger/journal/" + NONE, `/api/print/document?kind=ledger&id=${NONE}`]) todo.push(async () => { const r = await call(job, "GET", p); check(`${job} is refused ${p}: ${r.status}`, p.includes("%") ? [403, 404, 405].includes(r.status) : r.status === 403); });   // an encoded address finds nothing
      for (const [p, by] of OWN_LISTS) if (!anyOf(by, job)) todo.push(async () => { const r = await call(job, "GET", p); check(`${job} is refused ${p}: ${r.status}`, r.status === 403); });
      for (const [m, p, by] of WRITES) todo.push(async () => { const r = await call(job, m, p); check(`${job} ${m} ${p}: ${r.status} ${r.body?.error ?? ""}`, anyOf(by, job) ? r.status !== 403 && r.status < 500 : r.status === 403); });
      for (const [m, p, b, by] of SPLIT) todo.push(async () => { const r = await call(job, m, p, b); check(`${job} ${m} ${p} ${JSON.stringify(b)}: ${r.status} ${r.body?.error ?? ""}`, anyOf(by, job) ? r.status !== 403 && r.status < 500 : r.status === 403); });
      await Promise.all([0, 1, 2].map(async () => { for (let next; (next = todo.shift());) await next(); }));   // three at a time each
    }));
    console.log(failed ? `${failed} failed` : "every job: its own work answers, everybody else's is refused");
  } finally { if (mode !== "keep") await clean(); }
  process.exit(failed ? 1 : 0);
}
main().catch(e => { console.error(e); process.exit(1); });
