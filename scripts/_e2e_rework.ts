/**
 * Dev-database check of rework returns (0175): goods go back onto the original lot, are reworked in their own batch and
 * delivered again; the statement still balances; over-return, no-original, gate pass, void, billing, the ledger, our own
 * stock and other organisations. Creates its own records and removes them. Dev endpoint only.
 *
 *   npx tsx scripts/_e2e_rework.ts
 */
import { config as loadEnv } from "dotenv";
loadEnv({ path: ".env.local", quiet: true });
if (!process.env.DATABASE_URL && process.env.DATABASE_URL_UNPOOLED) process.env.DATABASE_URL = process.env.DATABASE_URL_UNPOOLED;

let failed = 0;
const check = (name: string, pass: boolean, detail = "") => { console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? "  - " + detail : ""}`); if (!pass) failed++; };
const refused = async (p: Promise<unknown>) => p.then(() => null, (e: any) => String(e?.message ?? e));
const near = (a: number | null | undefined, b: number) => a != null && Math.abs(a - b) < 1e-5;

async function main() {
  if (!process.env.DATABASE_URL?.includes("ep-ancient-math-ab44z2jn")) throw new Error("Refusing to run: not the dev endpoint");
  const { db } = await import("../db");
  const S = await import("../db/schema");
  const { and, eq, inArray, sql } = await import("drizzle-orm");
  const R = await import("../lib/dyeing/receiving-server");
  const H = await import("../lib/dyeing/shades-server");
  const O = await import("../lib/dyeing/owned-stock-server");
  const B = await import("../lib/dyeing/batches-server");
  const T = await import("../lib/dyeing/tracking-server");
  const D = await import("../lib/dyeing/delivery-server");
  const W = await import("../lib/dyeing/rework-server");
  const St = await import("../lib/dyeing/statement-server");
  const Rep = await import("../lib/dyeing/reports-server");
  const Inv = await import("../lib/accounting/delivery-invoice");
  const V = await import("../lib/inventory/valuation");

  const orgs = await db.select({ id: S.organisations.id }).from(S.organisations).limit(2);
  const [orgId, otherOrg] = [orgs[0].id, orgs[1].id];
  const stamp = Date.now();
  let partyId = "", itemId = "", wc = "";
  const journals = async () => Number((await db.select({ n: sql<number>`count(*)::int` }).from(S.journalEntries).where(eq(S.journalEntries.orgId, orgId)))[0].n);
  const ownStock = async () => JSON.stringify((await db.select({ q: sql<string>`coalesce(sum(${S.apItems.onHandQty}),0)`, v: sql<string>`coalesce(sum(${S.apItems.invValue}),0)` }).from(S.apItems).where(eq(S.apItems.orgId, orgId)))[0]);
  const lotRow = async (id: string) => (await db.select().from(S.inventoryLots).where(eq(S.inventoryLots.id, id)))[0];
  const hold = async (id: string) => (await V.allocatedByLot(orgId, [id])).get(id) ?? 0;
  const placed = async (id: string) => Number((await db.select({ q: sql<string>`coalesce(sum(${S.inventoryLotLocations.qty}),0)` }).from(S.inventoryLotLocations).where(eq(S.inventoryLotLocations.lotId, id)))[0].q);
  const statement = async () => St.customerStatement(orgId, partyId, "2026-12-01", "2026-12-31");
  const run = async (id: string, inQ: number, outQ: number) => { await B.setLoadStatus(orgId, id, "Running"); await T.completeLoad(orgId, id, { inQty: inQ, outQty: outQ }); };

  try {
    const [p] = await db.insert(S.parties).values({ orgId, partyType: "customer", name: `E2E Rework ${stamp}` } as any).returning({ id: S.parties.id });
    partyId = p.id;
    const [it] = await db.insert(S.apItems).values({ orgId, source: "native", name: `E2E rework jersey ${stamp}`, customerMaterial: true, productType: "RawMaterial", baseUom: "kg", status: "Active", materialSpec: { type: "fabric" } } as any).returning({ id: S.apItems.id });
    itemId = it.id;
    const shade = (await H.createShade(orgId, { partyId, name: "Slate", depth: "dark" }, null)).shade!;
    const [machine] = await db.insert(S.workCentres).values({ orgId, name: `E2E rework jet ${stamp}`, labourRate: "0", overheadRate: "0", loadUom: "kg", maxLoad: "500" } as any).returning({ id: S.workCentres.id });
    wc = machine.id;
    const journalsBefore = await journals(), stockBefore = await ownStock();

    // ── first pass: receive 100, dye (95 out), deliver ──
    const rc = await R.receiveGatePass(orgId, { partyId, gatePassNo: `IN ${stamp}`, gatePassDate: "2026-12-20", receivedDate: "2026-12-20",
      lines: [{ itemId, shadeId: shade.id, rollsGate: 2, weightGate: 100, method: "total", rollsReceived: 2, weightReceived: 100 }] }, null);
    const lot = rc.lots[0].id, lotNo = rc.lots[0].lotNo!;
    const first = await B.createLoads(orgId, { lotIds: [lot], loads: [{ workCentreId: wc, qty: 100 }] }, null);
    await run(first.loads[0].id, 100, 95);
    const d1 = await D.postDelivery(orgId, { partyId, date: "2026-12-21", lines: [{ batchId: first.loads[0].id, lotId: lot, qty: 95 }] }, null);
    check("first pass delivered and the lot emptied", near(Number((await lotRow(lot)).remainingQty), 0));

    const found = await W.searchReturnable(orgId, partyId, lotNo);
    check("the lot is found by number with what was delivered", found.length === 1 && near(found[0].delivered, 95) && found[0].shade === "Slate" && found[0].deliveryLines.length === 1);
    const dLine = found[0].deliveryLines[0].id;

    const ret = (no: string, more: object = {}, head: object = {}) => ({ partyId, gatePassNo: no, gatePassDate: "2026-12-22", receivedDate: "2026-12-22", expectedDate: "2026-12-28", ...head,
      lines: [{ lotId: lot, deliveryLineId: dLine, reason: "Colour re-matching", fault: "review", work: "redye", rollsGate: 1, weightGate: 20, method: "total", rollsReceived: 1, weightReceived: 20, ...more }] });
    const dup = await refused(W.receiveReturn(orgId, ret(`in${stamp}`), null));
    check("a gate pass used for receiving cannot be used for a return", !!dup && /already received/.test(dup), dup ?? "");

    const r1 = await W.receiveReturn(orgId, ret(`RW ${stamp}`), null);
    const l1 = await lotRow(lot);
    check("the return goes back onto the original lot", near(Number(l1.remainingQty), 20) && l1.status === "Open" && near(await placed(lot), 20));
    check("returned goods are held for rework only", near(await hold(lot), 20));
    check("so they cannot be planned as a first batch", !!(await refused(B.createLoads(orgId, { lotIds: [lot], loads: [{ workCentreId: wc, qty: 20 }] }, null))));
    const [card] = await db.select().from(S.lotJobCards).where(eq(S.lotJobCards.lotId, lot));
    check("the new completion date is on the job card", card?.promisedDate === "2026-12-28" && card?.shade === "Slate");
    const dupRec = await refused(R.receiveGatePass(orgId, { partyId, gatePassNo: `rw${stamp}`, gatePassDate: "2026-12-22", receivedDate: "2026-12-22",
      lines: [{ itemId, shadeId: shade.id, rollsGate: 1, weightGate: 1, method: "total", rollsReceived: 1, weightReceived: 1 }] }, null));
    check("and a return's gate pass cannot be used for receiving", !!dupRec && /already received/.test(dupRec), dupRec ?? "");
    let st = await statement();
    check("the statement balances with a rework column", st.balanced && st.rows.length === 1 && near(st.rows[0].rework, 20) && near(st.rows[0].closing, 20) && near(st.rows[0].received, 100), JSON.stringify(st.rows));
    const voidD = await refused(D.voidDelivery(orgId, d1.id));
    check("a delivery whose goods came back cannot be voided", !!voidD && /rework/.test(voidD), voidD ?? "");
    check("the original receipt cannot be voided", !!(await refused(O.voidClientReceipt(orgId, rc.id))));
    check("nor the return voided as a receipt", !!(await refused(O.voidClientReceipt(orgId, r1.id))));

    // ── rework batch, delivered again ──
    const lineId = (await W.listReturns(orgId)).find(x => x.id === r1.id)!.lines[0].id;
    check("more than was returned cannot be planned", !!(await refused(W.planRework(orgId, lineId, { workCentreId: wc, qty: 25 }, null))));
    const rb = await W.planRework(orgId, lineId, { workCentreId: wc }, null);
    const [batch] = await db.select().from(S.processBatches).where(eq(S.processBatches.id, rb.id));
    check("the rework batch is a re-run of the original that holds the goods", batch.rerunOfId === first.loads[0].id && batch.fromReturn && near(await hold(lot), 20));
    check("nothing is left to plan", !!(await refused(W.planRework(orgId, lineId, { workCentreId: wc }, null))));
    const v1 = await refused(W.voidReturn(orgId, r1.id));
    check("a return with a rework batch cannot be voided", !!v1 && /reworking/.test(v1), v1 ?? "");
    await run(rb.id, 20, 19);
    const firstLoss = (await T.lossRowsFor(orgId, [lot]))[0], rwLoss = (await T.lossRowsFor(orgId, [lot], "rework"))[0];
    check("rework loss is kept apart from first-pass loss", near(firstLoss.lossQty, 5) && near(firstLoss.loadedQty, 100) && near(rwLoss.lossQty, 1) && near(rwLoss.loadedQty, 20));
    const avail = (await D.deliverableFor(orgId, partyId)).filter(s => s.available > 0);
    check("the rework output is deliverable", avail.length === 1 && avail[0].batchId === rb.id && near(avail[0].available, 19), JSON.stringify(avail.map(a => [a.batchNo, a.available])));
    const d2 = await D.postDelivery(orgId, { partyId, date: "2026-12-23", lines: [{ batchId: rb.id, lotId: lot, qty: 19 }] }, null);
    check("delivered again, the lot empties exactly", near(Number((await lotRow(lot)).remainingQty), 0) && near(await hold(lot), 0));
    const twice = await refused(D.voidDelivery(orgId, d1.id));
    check("sending reworked goods out again does not free the first delivery", !!twice && /rework/.test(twice), twice ?? "");
    st = await statement();
    const row = st.rows[0];
    check("statement: rework 20, rework loss 1, first loss 5, closing 0, balanced", st.balanced && near(row.rework, 20) && near(row.reworkLoss, 1) && near(row.loss, 5) && near(row.deliveredOut, 114) && near(row.closing, 0), JSON.stringify(row));
    const listed = (await D.listDeliveries(orgId, { partyId })).find(x => x.id === d2.id)!;
    check("a rework delivery is not billable", listed.billableLines === 0);
    const plan = await Inv.planDeliveryInvoice(orgId, [d2.id]);
    check("and invoicing it bills nothing", plan.lines.length === 0 && plan.problems.some(x => /Nothing to bill/.test(x)), JSON.stringify(plan.problems));
    check("the delivery note marks it as rework", (await D.deliveryNote(orgId, d2.id)).lines[0].rework === true);
    const rep = await Rep.loadReports(orgId, "2020-01-01", "2099-12-31");
    const mine = rep.machines.find(m => m.key === wc)!, mineRw = rep.rework.machines.find(m => m.key === wc)!;
    check("batch reports keep rework apart", mine.loads === 1 && near(mine.lossQty, 5) && mineRw.loads === 1 && near(mineRw.lossQty, 1));

    // ── fault and charge ──
    check("only an exporter's fault can be charged", !!(await refused(W.setFault(orgId, lineId, { fault: "dyer", charge: true }))));
    const f = await W.setFault(orgId, lineId, { fault: "exporter", charge: true });
    check("the choice is stored", f.charge && (await W.listReturns(orgId)).find(x => x.id === r1.id)!.lines[0].charge);
    const nowBillable = (await D.listDeliveries(orgId, { partyId })).find(x => x.id === d2.id)!;
    const chargedPlan = await Inv.planDeliveryInvoice(orgId, [d2.id]);
    check("charged exporter rework is billable", nowBillable.billableLines === 1 && !chargedPlan.problems.some(x => /Nothing to bill/.test(x)) && (chargedPlan.lines.length === 1 || chargedPlan.unpriced.length === 1), JSON.stringify(chargedPlan));
    const Rates = await import("../lib/dyeing/rates-server");
    const [income] = await db.select().from(S.accounts).where(and(eq(S.accounts.orgId, orgId), inArray(S.accounts.type, ["Income", "Other Income"]))).limit(1);
    const [svc] = income ? await db.insert(S.apItems).values({ orgId, name: "E2E rework service " + stamp, productType: "Service", canBeSold: true, incomeAccountId: income.id } as any).returning() : [];
    if (svc) {
      const rate = await Rates.createRate(orgId, { serviceItemId: svc.id, rate: 2, basis: "qty_out", partyId });
      const priced = await Inv.planDeliveryInvoice(orgId, [d2.id]);
      check("charged rework is priced at the service rate and says so", priced.lines.length === 1 && near(priced.total, 38) && /chargeable rework/.test(priced.lines[0].description), JSON.stringify(priced.lines));
      await db.delete(S.serviceRates).where(eq(S.serviceRates.id, rate.id));
      await db.delete(S.apItems).where(eq(S.apItems.id, svc.id));
    } else console.log("SKIP pricing: no income account in this organisation");
    const cost = (await Rep.loadReports(orgId, "2020-01-01", "2099-12-31")).reworkCost;
    check("cost of rework splits out the exporter's fault", cost.exporter.batches >= 1 && cost.charged.batches >= 1, JSON.stringify(cost));

    // ── over-return ──
    const over = ret(`OV ${stamp}`, { weightGate: 200, weightReceived: 200, deliveryLineId: null }, { expectedDate: "" });
    const noWhy = await refused(W.receiveReturn(orgId, over, null));
    check("returning more than delivered warns and needs a reason", !!noWhy && /more than was delivered/.test(noWhy), noWhy ?? "");
    const r2 = await W.receiveReturn(orgId, { ...over, lines: [{ ...over.lines[0], overReason: "Exporter added rolls" }] }, null);
    check("with a reason it is recorded", near(Number((await lotRow(lot)).remainingQty), 200) && (await W.listReturns(orgId)).find(x => x.id === r2.id)!.lines[0].over > 0);
    await W.voidReturn(orgId, r2.id);
    check("voiding takes it off the lot again", near(Number((await lotRow(lot)).remainingQty), 0) && near(await placed(lot), 0) && near(await hold(lot), 0));
    check("a voided return's gate pass can be used again", (await refused(W.receiveReturn(orgId, { ...over, lines: [{ ...over.lines[0], overReason: "again" }] }, null).then(x => W.voidReturn(orgId, x.id)))) === null);

    // ── delivered before the app ──
    const old = { partyId, gatePassNo: `OLD ${stamp}`, gatePassDate: "2026-12-22", receivedDate: "2026-12-22",
      lines: [{ typedLotNo: "PAPER-7", itemId, shadeId: shade.id, reason: "Damage", fault: "dyer", work: "wash", rollsGate: 1, weightGate: 30, method: "rolls", rolls: "30" }] };
    const r3 = await W.receiveReturn(orgId, old, null);
    const o = (await W.listReturns(orgId)).find(x => x.id === r3.id)!.lines[0];
    const oldLot = (await db.select().from(S.inventoryLots).where(and(eq(S.inventoryLots.orgId, orgId), eq(S.inventoryLots.sourceId, r3.id))))[0];
    check("a no-original line makes its own lot, marked as such", o.noOriginal && oldLot.sourceLotNo === "PAPER-7" && near(Number(oldLot.remainingQty), 30) && Number(oldLot.unitCost) === 0);
    st = await statement();
    const oldRow = st.rows.find(x => x.lotId === oldLot.id)!;
    check("it shows on the statement as rework, not received", st.balanced && near(oldRow.rework, 30) && near(oldRow.received, 0), JSON.stringify(oldRow));
    const ob = await W.planRework(orgId, o.id, { workCentreId: wc }, null);
    check("it can be batched", (await db.select().from(S.processBatches).where(eq(S.processBatches.id, ob.id)))[0].fromReturn);
    check("and not voided while batched", !!(await refused(W.voidReturn(orgId, r3.id))));
    await B.setLoadStatus(orgId, ob.id, "Cancelled");
    await W.voidReturn(orgId, r3.id);
    check("cancelled and voided, the lot is gone", !(await lotRow(oldLot.id)));

    const r4 = await W.receiveReturn(orgId, { ...old, gatePassNo: `OLD2 ${stamp}`, lines: [{ ...old.lines[0], typedLotNo: "PAPER-8" }] }, null);
    const o4 = (await W.listReturns(orgId)).find(x => x.id === r4.id)!.lines[0];
    const lot4 = (await db.select().from(S.inventoryLots).where(and(eq(S.inventoryLots.orgId, orgId), eq(S.inventoryLots.sourceId, r4.id))))[0];
    const ob4 = await W.planRework(orgId, o4.id, { workCentreId: wc }, null);
    await run(ob4.id, 30, 28);
    const d4 = await D.postDelivery(orgId, { partyId, date: "2026-12-23", lines: [{ batchId: ob4.id, lotId: lot4.id, qty: 28 }] }, null);
    const undone = await refused(D.voidDelivery(orgId, d4.id));
    check("a delivery of goods from before the app can still be voided", undone === null, undone ?? "");

    // ── another organisation ──
    check("another organisation cannot record, void, plan or charge", !!(await refused(W.receiveReturn(otherOrg, ret(`X ${stamp}`), null)))
      && !!(await refused(W.voidReturn(otherOrg, r1.id))) && !!(await refused(W.planRework(otherOrg, lineId, { workCentreId: wc }, null)))
      && !!(await refused(W.setFault(otherOrg, lineId, { fault: "dyer" }))) && !!(await refused(W.searchReturnable(otherOrg, partyId, lotNo))));
    check("nor see the returns", !(await W.listReturns(otherOrg)).some(x => x.id === r1.id));

    check("no journal entry", (await journals()) === journalsBefore);
    check("our own stock is unchanged", (await ownStock()) === stockBefore);
  } finally {
    if (partyId) {
      const dels = (await db.select({ id: S.customerDeliveries.id }).from(S.customerDeliveries).where(eq(S.customerDeliveries.partyId, partyId))).map(x => x.id);
      if (dels.length) await db.delete(S.customerDeliveries).where(inArray(S.customerDeliveries.id, dels));
      await db.delete(S.processBatches).where(eq(S.processBatches.ownerPartyId, partyId));
      await db.delete(S.inventoryMovements).where(and(eq(S.inventoryMovements.orgId, orgId), eq(S.inventoryMovements.itemId, itemId)));
      await db.delete(S.inventoryLots).where(and(eq(S.inventoryLots.orgId, orgId), eq(S.inventoryLots.itemId, itemId)));
      await db.delete(S.clientReceipts).where(eq(S.clientReceipts.partyId, partyId));   // rework lines go with them
      await db.delete(S.dyeLots).where(eq(S.dyeLots.partyId, partyId));
      await db.delete(S.shades).where(eq(S.shades.partyId, partyId));
      if (itemId) await db.delete(S.apItems).where(eq(S.apItems.id, itemId));
      await db.delete(S.parties).where(eq(S.parties.id, partyId));
    }
    if (wc) await db.delete(S.workCentres).where(eq(S.workCentres.id, wc));
    console.log("cleaned up");
  }
  console.log(failed ? `${failed} FAILED` : "all passed");
  process.exit(failed ? 1 : 0);
}
main().catch(e => { console.error(e); process.exit(1); });
