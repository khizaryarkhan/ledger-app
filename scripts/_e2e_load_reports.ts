/**
 * Dev-database check of the machine-load reports. Proves, against real finished loads on two machines with known quantities, run times and a
 * stoppage, that the figures per machine and per customer are exact (loss weighted by what went in, throughput per running hour, load factor,
 * downtime), that a load with no run time adds quantity but no hours, that re-runs are counted and grouped by reason against first-time
 * loads, that the period and organisation boundaries hold, and that reading writes nothing. Creates its own data and removes it.
 * Dev endpoint only.
 *
 *   npx tsx scripts/_e2e_load_reports.ts
 */
import { config as loadEnv } from "dotenv";
loadEnv({ path: ".env.local", quiet: true });
if (!process.env.DATABASE_URL && process.env.DATABASE_URL_UNPOOLED) process.env.DATABASE_URL = process.env.DATABASE_URL_UNPOOLED;

let failed = 0;
const check = (name: string, pass: boolean, detail = "") => { console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? "  - " + detail : ""}`); if (!pass) failed++; };
const refused = async (p: Promise<unknown>) => p.then(() => null, (e: any) => String(e?.message ?? e));
const near = (a: number | null | undefined, b: number, eps = 1e-3) => a != null && Math.abs(a - b) < eps;
const day = (offset: number) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);

async function main() {
  if (!process.env.DATABASE_URL?.includes("ep-ancient-math-ab44z2jn")) throw new Error("Refusing to run: not the dev endpoint");
  const { db } = await import("../db");
  const S = await import("../db/schema");
  const { and, eq, inArray, sql } = await import("drizzle-orm");
  const O = await import("../lib/dyeing/owned-stock-server");
  const B = await import("../lib/dyeing/batches-server");
  const T = await import("../lib/dyeing/tracking-server");
  const R = await import("../lib/dyeing/reports-server");
  const { kindOf } = await import("../lib/inventory/item-kinds");
  const { dimensionOf } = await import("../lib/inventory/uom");

  const items = (await db.select().from(S.apItems)).filter(i => kindOf(i.productType).tracked && i.baseUom && dimensionOf(i.baseUom) === "mass");
  let orgId = "", item: (typeof items)[number] | undefined, party: typeof S.parties.$inferSelect | undefined;
  for (const it of items) {
    const ps = await db.select().from(S.parties).where(and(eq(S.parties.orgId, it.orgId), eq(S.parties.partyType, "customer")));
    if (ps.length) { orgId = it.orgId; item = it; party = ps[0]; break; }
  }
  if (!item || !party) { console.log("Need a customer and a weight-measured stocked item on dev; nothing to check."); return; }
  const otherOrg = "00000000-0000-0000-0000-000000000000";
  const made: { receipts: string[]; lots: string[]; batches: string[]; wcs: string[]; downtime: string[] } = { receipts: [], lots: [], batches: [], wcs: [], downtime: [] };
  const counts = async () => {
    const r = (await db.execute(sql`select (select count(*) from process_batches where org_id = ${orgId})::int b, (select count(*) from inventory_movements where org_id = ${orgId})::int m, (select count(*) from journal_entries where org_id = ${orgId})::int j`)) as any;
    const x = (r.rows ?? r)[0]; return `${x.b}/${x.m}/${x.j}`;
  };
  const from = day(-1), to = day(1);

  try {
    const base = await R.loadReports(orgId, from, to);
    const baseUneven = base.reasons.find(r => r.reason === "uneven");

    const rc = await O.postClientReceipt(orgId, { partyId: party.id, receivedDate: "2026-12-10", clientRef: `E2E-RPT-${Date.now().toString(36)}`, lines: [{ itemId: item.id, qty: 1200, sourceLotNo: "E2E-RPT-K1" }] } as any, null);
    made.receipts.push(rc.id); made.lots.push(rc.lots[0].id);
    const tag = Date.now().toString(36);
    const [m1] = await db.insert(S.workCentres).values({ orgId, name: `E2E-RPT-M1-${tag}`, labourRate: "0", overheadRate: "0", loadUom: "kg", maxLoad: "500" } as any).returning();
    const [m2] = await db.insert(S.workCentres).values({ orgId, name: `E2E-RPT-M2-${tag}`, labourRate: "0", overheadRate: "0", loadUom: "kg", maxLoad: "200" } as any).returning();
    made.wcs.push(m1.id, m2.id);
    const planned = await B.createLoads(orgId, { lotIds: [rc.lots[0].id], loads: [{ workCentreId: m1.id, qty: 500 }, { workCentreId: m1.id, qty: 500 }, { workCentreId: m2.id, qty: 200 }] }, null);
    made.batches.push(...planned.loads.map(l => l.id));
    const [A, Bl, C] = planned.loads;
    // Finish a load, then set how long it ran: its start is moved back from its end.
    const run = async (id: string, i: number, o: number, hours: number) => {
      await B.setLoadStatus(orgId, id, "Running"); await T.completeLoad(orgId, id, { inQty: i, outQty: o });
      await db.execute(sql`update process_batches set started_at = ended_at - (${hours} * interval '1 hour') where id = ${id}`);
    };
    await run(A.id, 500, 470, 2); await run(Bl.id, 500, 480, 1); await run(C.id, 200, 190, 4);
    const re = await T.createRerun(orgId, { fromId: A.id, reason: "uneven", qty: 100, workCentreId: m1.id }, null); made.batches.push(re.id);
    await run(re.id, 100, 98, 1);
    // A stoppage on machine 1 that lies inside load A's run only (30 minutes).
    const [endedA] = (await db.select({ e: S.processBatches.endedAt }).from(S.processBatches).where(eq(S.processBatches.id, A.id)));
    const [dt] = await db.insert(S.productionDowntime).values({ orgId, workCentreId: m1.id, startedAt: new Date(endedA.e!.getTime() - 90 * 60000), endedAt: new Date(endedA.e!.getTime() - 60 * 60000), reason: "maintenance" } as any).returning();
    made.downtime.push(dt.id);

    const before = await counts();
    const rep = await R.loadReports(orgId, from, to);
    const r1 = rep.machines.find(r => r.key === m1.id)!, r2 = rep.machines.find(r => r.key === m2.id)!;
    check("machine 1: 3 loads (2 first-time, 1 re-run), 1,100 in, 1,048 out, 52 lost", r1.loads === 3 && r1.firstTime === 2 && r1.reruns === 1 && near(r1.inQty, 1100) && near(r1.outQty, 1048) && near(r1.lossQty, 52), JSON.stringify([r1.loads, r1.inQty, r1.outQty]));
    check("loss is weighted by what went in (52 / 1,100 = 4.73 %), not an average of percentages", near(r1.lossPct, 4.7273, 1e-3), `${r1.lossPct}`);
    check("run hours 4 and throughput 262 per hour (1,048 / 4)", near(r1.hours, 4, 0.01) && near(r1.throughput, 262, 0.5), `${r1.hours} / ${r1.throughput}`);
    check("average load factor 73.33 % (500, 500 and 100 against a 500 machine)", near(r1.avgLoadFactor, 73.33, 0.05), `${r1.avgLoadFactor}`);
    check("downtime 30 minutes falls on the one load it overlapped", r1.downtimeMinutes >= 29 && r1.downtimeMinutes <= 31, `${r1.downtimeMinutes}`);
    check("re-run rate 50 % (1 of 2 first-time loads)", near(r1.rerunPct, 50));
    check("machine 2: 1 load, 200 in, 190 out, 4 h, 47.5 per hour, fully loaded", r2.loads === 1 && near(r2.inQty, 200) && near(r2.outQty, 190) && near(r2.hours, 4, 0.01) && near(r2.throughput, 47.5, 0.1) && near(r2.avgLoadFactor, 100, 0.05));
    check("machine 2 had no re-runs and no downtime", r2.reruns === 0 && r2.rerunPct === 0 && r2.downtimeMinutes === 0);
    const cu = rep.customers.find(r => r.key === party!.id)!;
    check("the customer: 4 loads, 1,300 in, 1,238 out", cu.loads === 4 && near(cu.inQty, 1300) && near(cu.outQty, 1238));
    const un = rep.reasons.find(r => r.reason === "uneven");
    check("the re-run appears by reason (one more 'uneven', 100 taken in)", (un?.loads ?? 0) - (baseUneven?.loads ?? 0) === 1 && near((un?.qty ?? 0) - (baseUneven?.qty ?? 0), 100));
    check("overall counts the 4 new loads", rep.overall.loads - base.overall.loads === 4 && rep.overall.reruns - base.overall.reruns === 1);
    check("reading wrote nothing (loads, movements, journal entries unchanged)", (await counts()) === before, `${before} -> ${await counts()}`);

    // A load with no recorded run time adds quantity but no hours.
    const [d] = await db.insert(S.processBatches).values({ orgId, batchNo: "E2E-RPT-D", workCentreId: m2.id, plannedQty: "10", status: "Done", actualInQty: "10", actualOutQty: "9", endedAt: new Date(), ownerPartyId: party.id } as any).returning();
    made.batches.push(d.id);
    const rep2 = await R.loadReports(orgId, from, to);
    const s2 = rep2.machines.find(r => r.key === m2.id)!;
    check("a load with no run time adds quantity (199 out) but no hours (still 4)", s2.loads === 2 && near(s2.outQty, 199) && near(s2.hours, 4, 0.01));
    check("and throughput leaves its quantity out as well as its hours: 190 / 4", near(s2.throughput, 47.5, 0.1), `${s2.throughput}`);
    // A finished load that never recorded figures is counted and named, not silently dropped.
    const [e] = await db.insert(S.processBatches).values({ orgId, batchNo: "E2E-RPT-E", workCentreId: m2.id, plannedQty: "10", status: "Done", endedAt: new Date() } as any).returning();
    made.batches.push(e.id);
    const rep3 = await R.loadReports(orgId, from, to);
    check("a finished load with no recorded figures is counted apart and left out of the figures", rep3.withoutFigures - base.withoutFigures === 1 && rep3.machines.find(r => r.key === m2.id)!.loads === 2);

    // Boundaries.
    const past = await R.loadReports(orgId, "2020-01-01", "2020-01-31");
    check("a period in the past has none of these loads", !past.machines.some(r => r.key === m1.id || r.key === m2.id));
    const other = await R.loadReports(otherOrg, from, to);
    check("another organisation sees none of it", other.loads === 0 && other.machines.length === 0);
    check("an end date before the start is refused", /after/.test(String(await refused(R.loadReports(orgId, to, from)))));
    check("an impossible date is refused", !!(await refused(R.loadReports(orgId, "2026-02-31", to))));
  } finally {
    if (made.downtime.length) await db.delete(S.productionDowntime).where(inArray(S.productionDowntime.id, made.downtime)).catch(() => {});
    if (made.batches.length) await db.delete(S.processBatches).where(inArray(S.processBatches.id, made.batches)).catch(() => {});
    if (made.wcs.length) await db.delete(S.workCentres).where(inArray(S.workCentres.id, made.wcs)).catch(() => {});
    if (made.lots.length) await db.delete(S.inventoryMovements).where(inArray(S.inventoryMovements.lotId, made.lots)).catch(() => {});
    if (made.lots.length) await db.delete(S.inventoryLots).where(inArray(S.inventoryLots.id, made.lots)).catch(() => {});
    if (made.receipts.length) await db.delete(S.clientReceipts).where(inArray(S.clientReceipts.id, made.receipts)).catch(() => {});
  }
  console.log(failed ? `\n${failed} CHECK(S) FAILED` : "\nALL CHECKS PASSED");
  process.exit(failed ? 1 : 0);
}
main().catch(e => { console.error(e); process.exit(1); });
