/**
 * Dev-database check of the customer stock statement and goods-in-process. Proves, against real receipts, loads, losses and deliveries,
 * that a statement adds up (opening + received - delivered - loss = closing) for any period, that its closing figure matches what the lot
 * actually holds on that date, that an earlier period shows the position as it was then, that nothing is written by reading, that another
 * customer or organisation sees none of it, and that goods in process split into awaiting / planned / running / finished correctly.
 * Creates its own data and removes it. Dev endpoint only.
 *
 *   npx tsx scripts/_e2e_customer_statement.ts
 */
import { config as loadEnv } from "dotenv";
loadEnv({ path: ".env.local", quiet: true });
if (!process.env.DATABASE_URL && process.env.DATABASE_URL_UNPOOLED) process.env.DATABASE_URL = process.env.DATABASE_URL_UNPOOLED;

let failed = 0;
const check = (name: string, pass: boolean, detail = "") => { console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? "  - " + detail : ""}`); if (!pass) failed++; };
const refused = async (p: Promise<unknown>) => p.then(() => null, (e: any) => String(e?.message ?? e));
const near = (a: number | null | undefined, b: number, eps = 1e-4) => a != null && Math.abs(a - b) < eps;

async function main() {
  if (!process.env.DATABASE_URL?.includes("ep-ancient-math-ab44z2jn")) throw new Error("Refusing to run: not the dev endpoint");
  const { db } = await import("../db");
  const S = await import("../db/schema");
  const { and, eq, inArray, sql } = await import("drizzle-orm");
  const O = await import("../lib/dyeing/owned-stock-server");
  const B = await import("../lib/dyeing/batches-server");
  const T = await import("../lib/dyeing/tracking-server");
  const D = await import("../lib/dyeing/delivery-server");
  const R = await import("../lib/dyeing/statement-server");
  const { kindOf } = await import("../lib/inventory/item-kinds");
  const { dimensionOf } = await import("../lib/inventory/uom");

  const items = (await db.select().from(S.apItems)).filter(i => kindOf(i.productType).tracked && i.baseUom && dimensionOf(i.baseUom) === "mass");
  let orgId = "", item: (typeof items)[number] | undefined, party: typeof S.parties.$inferSelect | undefined, stranger: typeof S.parties.$inferSelect | undefined;
  for (const it of items) {
    const ps = await db.select().from(S.parties).where(and(eq(S.parties.orgId, it.orgId), eq(S.parties.partyType, "customer")));
    if (ps.length) { orgId = it.orgId; item = it; party = ps[0]; stranger = ps[1]; break; }
  }
  if (!item || !party) { console.log("Need a customer and a weight-measured stocked item on dev; nothing to check."); return; }
  const otherOrg = "00000000-0000-0000-0000-000000000000";
  const made: { receipts: string[]; lots: string[]; batches: string[]; deliveries: string[]; wc?: string } = { receipts: [], lots: [], batches: [], deliveries: [] };
  const counts = async () => {
    const r = (await db.execute(sql`select (select count(*) from inventory_movements where org_id = ${orgId})::int m, (select count(*) from customer_deliveries where org_id = ${orgId})::int d, (select count(*) from journal_entries where org_id = ${orgId})::int j`)) as any;
    const x = (r.rows ?? r)[0]; return `${x.m}/${x.d}/${x.j}`;
  };

  try {
    // Lot K1: received 10 Dec; loads of 500 giving 470 and 480 (50 lost over 1,000); handed back 470 on 21 Dec and 380 on 23 Dec.
    const rc = await O.postClientReceipt(orgId, { partyId: party.id, receivedDate: "2026-12-10", clientRef: `E2E-STM-${Date.now().toString(36)}`, lines: [
      { itemId: item.id, qty: 1000, sourceLotNo: "E2E-STM-K1" }, { itemId: item.id, qty: 500, sourceLotNo: "E2E-STM-K2" },
    ] } as any, null);
    made.receipts.push(rc.id);
    const k1 = rc.lots.find(l => l.sourceLotNo === "E2E-STM-K1")!, k2 = rc.lots.find(l => l.sourceLotNo === "E2E-STM-K2")!;
    made.lots.push(k1.id, k2.id);
    const [wc] = await db.insert(S.workCentres).values({ orgId, name: `E2E-STM-${Date.now().toString(36)}`, labourRate: "0", overheadRate: "0", loadUom: "kg", maxLoad: "500" } as any).returning();
    made.wc = wc.id;
    const p1 = await B.createLoads(orgId, { lotIds: [k1.id], loads: [{ workCentreId: wc.id, qty: 500 }, { workCentreId: wc.id, qty: 500 }] }, null);
    made.batches.push(...p1.loads.map(l => l.id));
    const run = async (id: string, i: number, o: number) => { await B.setLoadStatus(orgId, id, "Running"); await T.completeLoad(orgId, id, { inQty: i, outQty: o }); };
    await run(p1.loads[0].id, 500, 470); await run(p1.loads[1].id, 500, 480);

    // Before any delivery: K1 is wholly finished and waiting; K2 is untouched.
    let wip = await R.goodsInProcess(orgId, party.id);
    const w1 = wip.rows.find(r => r.lotId === k1.id)!, w2 = wip.rows.find(r => r.lotId === k2.id)!;
    check("a finished lot's whole quantity is waiting to be handed back (1,000 finished)", near(w1.held, 1000) && near(w1.finished, 1000) && w1.awaiting === 0 && w1.planned === 0 && w1.running === 0);
    check("an untouched lot is all awaiting processing (500)", near(w2.held, 500) && near(w2.awaiting, 500) && w2.finished === 0);

    const d1 = await D.postDelivery(orgId, { partyId: party.id, date: "2026-12-21", lines: [{ batchId: p1.loads[0].id, lotId: k1.id, qty: 470 }] }, null); made.deliveries.push(d1.id);
    const d2 = await D.postDelivery(orgId, { partyId: party.id, date: "2026-12-23", lines: [{ batchId: p1.loads[1].id, lotId: k1.id, qty: 380 }] }, null); made.deliveries.push(d2.id);

    // ── The statement for the whole of December.
    const before = await counts();
    const st = await R.customerStatement(orgId, party.id, "2026-12-01", "2026-12-31");
    const r1 = st.rows.find(r => r.lotId === k1.id)!;
    check("the statement names the customer and the period", st.customer.id === party.id && st.from === "2026-12-01" && st.to === "2026-12-31");
    check("received 1,000 and nothing held before the period", near(r1.received, 1000) && r1.opening === 0);
    // Lot K1 gave up 470 x 1000/950 = 494.736842, then 380 x 1000/950 = 400 (the lot empties its loss share exactly).
    check("handed back 850 (470 + 380) and lost 44.74 (the share released with them)", near(r1.deliveredOut, 850) && near(r1.loss, 44.736842), `${r1.deliveredOut} / ${r1.loss}`);
    check("closing 105.26 = opening + received - delivered - loss", near(r1.closing, 105.263158) && near(r1.opening + r1.received - r1.deliveredOut - r1.loss, r1.closing));
    check("and it matches what the lot actually holds", r1.balances === true && near(Number((await db.select().from(S.inventoryLots).where(eq(S.inventoryLots.id, k1.id)))[0].remainingQty), r1.closing));
    check("the whole statement balances (K2 untouched: 500 held, received only)", st.balanced === true && near(st.rows.find(r => r.lotId === k2.id)!.closing, 500));
    check("totals add within the unit and carry the unit", st.totals.length === 1 && st.totals[0].uom === item.baseUom && near(st.totals[0].received, 1500) && near(st.totals[0].closing, 605.263158));
    check("it carries both lot numbers for the customer's own records", r1.sourceLotNo === "E2E-STM-K1" && !!r1.lotNo);

    // ── Other periods show the position as it was then.
    const mid = await R.customerStatement(orgId, party.id, "2026-12-15", "2026-12-31");
    const m1 = mid.rows.find(r => r.lotId === k1.id)!;
    check("a later period opens with what was held (1,000) and shows no receipt", near(m1.opening, 1000) && m1.received === 0 && near(m1.closing, 105.263158) && m1.balances);
    const early = await R.customerStatement(orgId, party.id, "2026-12-01", "2026-12-22");
    const e1 = early.rows.find(r => r.lotId === k1.id)!;
    check("a period that ends before the second delivery shows only the first (held 505.26 then)", near(e1.deliveredOut, 470) && near(e1.closing, 505.263158) && e1.balances === true && early.balanced);
    const pre = await R.customerStatement(orgId, party.id, "2026-12-01", "2026-12-05");
    check("a period before the goods arrived is empty", pre.rows.length === 0 && pre.balanced && pre.totals.length === 0);
    const after = await R.customerStatement(orgId, party.id, "2027-01-01", "2027-01-31");
    check("a period after everything: opening 105.26, nothing moves, closing the same", near(after.rows.find(r => r.lotId === k1.id)!.opening, 105.263158) && near(after.rows.find(r => r.lotId === k1.id)!.closing, 105.263158) && after.balanced);

    // ── Read-only, and scoped.
    check("reading wrote nothing (movements, deliveries and journal entries unchanged)", (await counts()) === before, `${before} -> ${await counts()}`);
    if (stranger) {
      const other = await R.customerStatement(orgId, stranger.id, "2026-12-01", "2026-12-31");
      check("another customer's statement shows none of these lots", !other.rows.some(r => r.lotId === k1.id || r.lotId === k2.id));
    }
    check("another organisation cannot read this customer", /customer was not found/.test(String(await refused(R.customerStatement(otherOrg, party.id, "2026-12-01", "2026-12-31")))));
    check("goods in process shows none of it to another organisation", (await R.goodsInProcess(otherOrg, party.id)).rows.length === 0);
    check("an end date before the start is refused", /after/.test(String(await refused(R.customerStatement(orgId, party.id, "2026-12-31", "2026-12-01")))));
    check("an impossible date is refused", !!(await refused(R.customerStatement(orgId, party.id, "2026-02-31", "2026-12-01"))));
    check("no customer is refused", !!(await refused(R.customerStatement(orgId, "nope", "2026-12-01", "2026-12-31"))));

    // ── Goods in process after deliveries, and with planned and running loads.
    wip = await R.goodsInProcess(orgId, party.id);
    const x1 = wip.rows.find(r => r.lotId === k1.id)!;
    check("what is still held on a finished lot is its undelivered share (105.26 finished)", near(x1.held, 105.263158) && near(x1.finished, 105.263158) && x1.awaiting === 0 && x1.unexplained === 0);
    const p2 = await B.createLoads(orgId, { lotIds: [k2.id], loads: [{ workCentreId: wc.id, qty: 300 }, { workCentreId: wc.id, qty: 100 }] }, null);
    made.batches.push(...p2.loads.map(l => l.id));
    await B.setLoadStatus(orgId, p2.loads[1].id, "Running");
    wip = await R.goodsInProcess(orgId, party.id);
    const y2 = wip.rows.find(r => r.lotId === k2.id)!;
    check("500 held: 100 awaiting, 300 planned, 100 running", near(y2.awaiting, 100) && near(y2.planned, 300) && near(y2.running, 100) && y2.finished === 0 && y2.unexplained === 0, `${y2.awaiting}/${y2.planned}/${y2.running}`);
    check("the totals add per unit and the parts add up to what is held", wip.totals.length === 1 && near(wip.totals[0].held, wip.totals[0].awaiting + wip.totals[0].planned + wip.totals[0].running + wip.totals[0].finished));
    check("the finished lot's figures did not change when another lot was planned", near(wip.rows.find(r => r.lotId === k1.id)!.held, x1.held));
    check("a bad customer id is refused", !!(await refused(R.goodsInProcess(orgId, "nope"))));
  } finally {
    if (made.deliveries.length) await db.delete(S.transactionLinks).where(inArray(S.transactionLinks.fromId, made.deliveries)).catch(() => {});
    if (made.deliveries.length) await db.delete(S.inventoryMovements).where(inArray(S.inventoryMovements.refId, made.deliveries)).catch(() => {});
    if (made.deliveries.length) await db.delete(S.customerDeliveries).where(inArray(S.customerDeliveries.id, made.deliveries)).catch(() => {});
    if (made.batches.length) await db.delete(S.processBatches).where(inArray(S.processBatches.id, made.batches)).catch(() => {});
    if (made.wc) await db.delete(S.workCentres).where(eq(S.workCentres.id, made.wc)).catch(() => {});
    if (made.lots.length) await db.delete(S.inventoryMovements).where(inArray(S.inventoryMovements.lotId, made.lots)).catch(() => {});
    if (made.lots.length) await db.delete(S.inventoryLots).where(inArray(S.inventoryLots.id, made.lots)).catch(() => {});
    if (made.receipts.length) await db.delete(S.clientReceipts).where(inArray(S.clientReceipts.id, made.receipts)).catch(() => {});
  }
  console.log(failed ? `\n${failed} CHECK(S) FAILED` : "\nALL CHECKS PASSED");
  process.exit(failed ? 1 : 0);
}
main().catch(e => { console.error(e); process.exit(1); });
