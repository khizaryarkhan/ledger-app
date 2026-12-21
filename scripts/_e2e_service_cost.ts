/**
 * Dev-database check of what a load costs to RUN. Proves, with real loads and a real work centre, that: the machine's labour and overhead are
 * charged for the hours (the standard when no run time was recorded, the recorded time when there is one, what the operator entered over both);
 * utilities are costed at the organisation's rates and an unrated one is said, not hidden; finishing costs the load without ever failing it;
 * a recalculation uses today's rates; a load that is not finished is not costed and a cancelled one takes no usage; the report carries the cost to
 * run and the total per unit; and NOTHING is posted to the ledger or the stock. Creates its own data, restores the rates, removes it.
 * Dev endpoint only.
 *
 *   npx tsx scripts/_e2e_service_cost.ts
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
  const C = await import("../lib/dyeing/service-cost-server");
  const { kindOf } = await import("../lib/inventory/item-kinds");
  const { dimensionOf } = await import("../lib/inventory/uom");

  const items = (await db.select().from(S.apItems)).filter(i => kindOf(i.productType).tracked && i.baseUom && dimensionOf(i.baseUom) === "mass");
  let orgId = "", item: (typeof items)[number] | undefined, party: typeof S.parties.$inferSelect | undefined;
  for (const it of items) {
    const ps = await db.select().from(S.parties).where(and(eq(S.parties.orgId, it.orgId), eq(S.parties.partyType, "customer")));
    if (ps.length) { orgId = it.orgId; item = it; party = ps[0]; break; }
  }
  if (!item || !party) { console.log("Need a customer and a weight-measured stocked item on dev; nothing to check."); return; }

  const counts = async () => {
    const r = (await db.execute(sql`select (select count(*) from journal_entries where org_id = ${orgId})::int j, (select count(*) from inventory_movements where org_id = ${orgId})::int m`)) as any;
    const x = (r.rows ?? r)[0]; return `${x.j}/${x.m}`;
  };
  const made = { wcs: [] as string[], batches: [] as string[], lots: [] as string[], receipts: [] as string[] };
  const priorRates = await db.select().from(S.utilityRates).where(eq(S.utilityRates.orgId, orgId));

  try {
    // Start from a known set of rates: power 0.20 per kWh, steam 30 per tonne, nothing for water.
    for (const k of ["power", "steam", "water", "effluent", "other"]) await C.setUtilityRate(orgId, k, null, null);
    await C.setUtilityRate(orgId, "power", "kWh", 0.2);
    await C.setUtilityRate(orgId, "steam", "tonne", 30);
    check("a bad kind or rate is refused", /Choose/.test(String(await refused(C.setUtilityRate(orgId, "gold", "g", 1)))) && /rate/.test(String(await refused(C.setUtilityRate(orgId, "power", "kWh", -1)))));
    const list = await C.listUtilityRates(orgId);
    check("every kind is listed, set or not", list.length === 5 && near(list.find(r => r.kind === "power")!.rate, 0.2) && list.find(r => r.kind === "water")!.rate === null);

    const rc = await O.postClientReceipt(orgId, { partyId: party.id, receivedDate: "2026-12-10", clientRef: `E2E-SC-${Date.now().toString(36)}`, lines: [{ itemId: item.id, qty: 1500, sourceLotNo: "E2E-SC-K1" }] } as any, null);
    made.receipts.push(rc.id); made.lots.push(rc.lots[0].id);
    const tag = Date.now().toString(36);
    const [wc] = await db.insert(S.workCentres).values({ orgId, name: `E2E-SC-${tag}`, labourRate: "8", overheadRate: "12", loadUom: "kg", maxLoad: "500", cycleHours: "6" } as any).returning();
    made.wcs.push(wc.id);
    const planned = await B.createLoads(orgId, { lotIds: [rc.lots[0].id], loads: [{ workCentreId: wc.id, qty: 400 }, { workCentreId: wc.id, qty: 400 }, { workCentreId: wc.id, qty: 400 }] }, null);
    made.batches.push(...planned.loads.map(l => l.id));
    const [L1, L2, L3] = planned.loads;

    check("a load that is not finished is not costed", /finished/.test(String(await refused(C.costLoad(orgId, L1.id)))));
    const before = await C.serviceCostFor(orgId, L1.id);
    check("but the screen already shows what it would cost: standard 6 h x (8 + 12) = 120.00", near(before.now.total, 120, 0.005) && before.now.basis === "standard" && before.frozen === null, `${before.now.total} ${before.now.basis}`);

    // L1: usage recorded while planned (power 150 kWh = 30, steam 2 t = 60), then run and finished instantly.
    const sv = await C.saveUsage(orgId, L1.id, { items: [{ kind: "power", qty: 150 }, { kind: "steam", qty: 2 }] });
    check("usage can be recorded before the load runs", sv.usage.items.length === 2 && near(sv.now.total, 210, 0.005), `${sv.now.total}`);
    await B.setLoadStatus(orgId, L1.id, "Running"); await T.completeLoad(orgId, L1.id, { inQty: 400, outQty: 380 });
    const j0 = await counts();
    const fin = await C.costOnFinish(orgId, L1.id);
    check("finishing costs it: an instant run falls back to the standard, 120 + 30 + 60 = 210.00", fin.costed === true && near((fin as any).total, 210, 0.005) && (fin as any).basis === "standard", JSON.stringify(fin));
    const [b1] = await db.select().from(S.processBatches).where(eq(S.processBatches.id, L1.id));
    const det = b1.serviceCostDetail as any;
    check("it is stored with how it was worked out (6 h, standard)", near(Number(b1.serviceCost), 210, 0.005) && det.basis === "standard" && near(det.hours, 6), JSON.stringify([det.basis, det.hours]));
    check("labour 48 and overhead 72 for 6 h, utilities 90", near(det.labour, 48) && near(det.overhead, 72) && near(det.utilities.reduce((s: number, u: any) => s + u.cost, 0), 90), JSON.stringify([det.labour, det.overhead]));

    // The recorded run time beats the standard: move the start back 2 hours.
    await db.execute(sql`update process_batches set started_at = ended_at - interval '2 hours' where id = ${L1.id}`);
    const rec = await C.costLoad(orgId, L1.id);
    check("a recorded run beats the standard: 2 h x 20 = 40 + 90 = 130.00", rec.basis === "recorded" && near(rec.hours, 2, 0.01) && near(rec.total, 130, 0.005), `${rec.total} ${rec.basis}`);
    // What the operator enters beats both, and recalculates a finished load straight away.
    const ent = await C.saveUsage(orgId, L1.id, { hours: 4, items: [{ kind: "power", qty: 150 }, { kind: "steam", qty: 2 }] });
    check("hours entered beat both and recost a finished load at once: 4 h x 20 = 80 + 90 = 170.00", ent.now.basis === "entered" && near(ent.frozen?.total, 170, 0.005), `${ent.frozen?.total}`);

    // Rates: change one, recalculate, and an unrated utility is said, not hidden.
    await C.setUtilityRate(orgId, "power", "kWh", 0.4);
    check("changing a rate does not move a figure already stored", near((await C.serviceCostFor(orgId, L1.id)).frozen?.total, 170, 0.005));
    const re = await C.costLoad(orgId, L1.id);
    check("recalculating uses today's rates: power 150 x 0.40 = 60, so 80 + 60 + 60 = 200.00", near(re.total, 200, 0.005), `${re.total}`);
    const wat = await C.saveUsage(orgId, L1.id, { hours: 4, items: [{ kind: "water", qty: 50 }] });
    check("a utility with no rate is costed at nothing and named", wat.now.unrated.includes("water") && near(wat.now.total, 80, 0.005), JSON.stringify(wat.now.unrated));

    // Validation, cancellation, and the third load.
    check("a bad usage is refused in words and changes nothing", /number/.test(String(await refused(C.saveUsage(orgId, L2.id, { items: [{ kind: "power", qty: -5 }] })))) && (await C.serviceCostFor(orgId, L2.id)).usage.items.length === 0);
    await B.setLoadStatus(orgId, L2.id, "Cancelled");
    check("a cancelled load takes no usage", /cancelled/i.test(String(await refused(C.saveUsage(orgId, L2.id, { hours: 1 })))));
    await B.setLoadStatus(orgId, L3.id, "Running"); await T.completeLoad(orgId, L3.id, { inQty: 400, outQty: 390 });
    await C.costOnFinish(orgId, L3.id);

    // Report: L1 (380 out, cost 80 with only water unrated) and L3 (390 out, standard 120 and no utilities).
    const rep = await R.loadReports(orgId, day(-1), day(1));
    const m = rep.machines.find(r => r.key === wc.id)!;
    check("the report: cost to run 200.00 over 770 out; total per unit 0.2597", near(m.serviceCost, 200, 0.01) && near(m.totalCostPerUnit, 200 / 770, 1e-3), `${m.serviceCost} / ${m.totalCostPerUnit}`);

    check("nothing was posted: no journal entry and no stock movement", (await counts()) === j0, `${j0} -> ${await counts()}`);
  } finally {
    // Put the rates back exactly as they were.
    await db.delete(S.utilityRates).where(eq(S.utilityRates.orgId, orgId)).catch(() => {});
    if (priorRates.length) await db.insert(S.utilityRates).values(priorRates as any).catch(() => {});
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
