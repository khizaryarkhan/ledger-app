/**
 * Dev-database check of customer deliveries. Proves, against real tables and the real receipt / load / loss code, that goods a
 * customer owns are handed back by quantity and lot number only (no journal entry, no cost, no change to our own stock), that a
 * delivery frees the lot's quantity AND the hold machine loads placed on it (what went out plus the lot's share of loss, exactly
 * emptying the lot at the end, re-runs included), that held / over-quantity / other-customer deliveries are refused, that a void
 * puts everything back, and that an invoiced delivery cannot be voided. Creates its own data and removes it. Dev endpoint only.
 *
 *   npx tsx scripts/_e2e_customer_delivery.ts
 */
import { config as loadEnv } from "dotenv";
loadEnv({ path: ".env.local", quiet: true });
if (!process.env.DATABASE_URL && process.env.DATABASE_URL_UNPOOLED) process.env.DATABASE_URL = process.env.DATABASE_URL_UNPOOLED;

let failed = 0;
const check = (name: string, pass: boolean, detail = "") => { console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? "  - " + detail : ""}`); if (!pass) failed++; };
const refused = async (p: Promise<unknown>) => p.then(() => null, (e: any) => String(e?.message ?? e));
const near = (a: number | null | undefined, b: number, eps = 1e-5) => a != null && Math.abs(a - b) < eps;

async function main() {
  if (!process.env.DATABASE_URL?.includes("ep-ancient-math-ab44z2jn")) throw new Error("Refusing to run: not the dev endpoint");
  const { db } = await import("../db");
  const S = await import("../db/schema");
  const { and, eq, inArray, sql } = await import("drizzle-orm");
  const O = await import("../lib/dyeing/owned-stock-server");
  const B = await import("../lib/dyeing/batches-server");
  const T = await import("../lib/dyeing/tracking-server");
  const D = await import("../lib/dyeing/delivery-server");
  const V = await import("../lib/inventory/valuation");
  const { kindOf } = await import("../lib/inventory/item-kinds");
  const { dimensionOf } = await import("../lib/inventory/uom");

  const items = (await db.select().from(S.apItems)).filter(i => kindOf(i.productType).tracked && i.baseUom && dimensionOf(i.baseUom) === "mass");
  let orgId = "", item: (typeof items)[number] | undefined, party: typeof S.parties.$inferSelect | undefined, stranger: typeof S.parties.$inferSelect | undefined;
  for (const it of items) {
    const ps = await db.select().from(S.parties).where(and(eq(S.parties.orgId, it.orgId), eq(S.parties.partyType, "customer")));
    if (ps.length) { orgId = it.orgId; item = it; party = ps[0]; stranger = ps[1]; break; }
  }
  if (!item || !party) { console.log("Need a customer and a stocked item measured by weight on dev; nothing to check."); return; }
  const otherOrg = "00000000-0000-0000-0000-000000000000";
  const made: { receipts: string[]; lots: string[]; batches: string[]; deliveries: string[]; wc?: string; links: string[] } = { receipts: [], lots: [], batches: [], deliveries: [], links: [] };
  const entryCount = async () => Number(((await db.execute(sql`select count(*)::int as n from journal_entries where org_id = ${orgId}`)) as any).rows?.[0]?.n ?? -1);
  const entriesBefore = await entryCount();
  const [cacheBefore] = await db.select({ q: S.apItems.onHandQty }).from(S.apItems).where(eq(S.apItems.id, item.id));
  const hold = async (lotId: string) => (await V.allocatedByLot(orgId, [lotId])).get(lotId) ?? 0;
  const lotRow = async (id: string) => (await db.select().from(S.inventoryLots).where(eq(S.inventoryLots.id, id)))[0];
  const placed = async (id: string) => Number((((await db.execute(sql`select coalesce(sum(qty),0) as q from inventory_lot_locations where lot_id = ${id}`)) as any).rows?.[0]?.q) ?? 0);

  try {
    // Two customer lots, received the real way (zero cost, no journal entry).
    const rc = await O.postClientReceipt(orgId, { partyId: party.id, receivedDate: "2026-12-20", clientRef: `E2E-DN-${Date.now().toString(36)}`, lines: [
      { itemId: item.id, qty: 1000, sourceLotNo: "E2E-K1" }, { itemId: item.id, qty: 500, sourceLotNo: "E2E-K2" },
    ] } as any, null);
    made.receipts.push(rc.id);
    const k1 = rc.lots.find(l => l.sourceLotNo === "E2E-K1")!, k2 = rc.lots.find(l => l.sourceLotNo === "E2E-K2")!;
    made.lots.push(k1.id, k2.id);
    const [wc] = await db.insert(S.workCentres).values({ orgId, name: `E2E-DLV-${Date.now().toString(36)}`, labourRate: "0", overheadRate: "0", loadUom: "kg", maxLoad: "500" } as any).returning();
    made.wc = wc.id;
    const planned = await B.createLoads(orgId, { lotIds: [k1.id, k2.id], loads: [{ workCentreId: wc.id, qty: 500 }, { workCentreId: wc.id, qty: 500 }, { workCentreId: wc.id, qty: 500 }] }, null);
    made.batches.push(...planned.loads.map(l => l.id));
    const fromK1 = planned.loads.filter(l => l.sources.every(s => s.lotId === k1.id)), fromK2 = planned.loads.filter(l => l.sources.every(s => s.lotId === k2.id));
    check("two loads from lot K1 and one from K2", fromK1.length === 2 && fromK2.length === 1);
    const [A, Bl] = fromK1, C = fromK2[0];
    const run = async (id: string, inQ: number, outQ: number) => { await B.setLoadStatus(orgId, id, "Running"); await T.completeLoad(orgId, id, { inQty: inQ, outQty: outQ }); };
    await run(A.id, 500, 470); await run(Bl.id, 500, 480); await run(C.id, 500, 490);
    await T.addCheck(orgId, C.id, { name: "Appearance", result: "Hold" }, null);

    check("machine loads hold the whole lot before any delivery", near(await hold(k1.id), 1000) && near(await hold(k2.id), 500));
    const rows0 = await D.deliverableFor(orgId, party.id);
    const rA = rows0.find(r => r.batchId === A.id)!, rB = rows0.find(r => r.batchId === Bl.id)!, rC = rows0.find(r => r.batchId === C.id)!;
    check("a finished load's out quantity is deliverable (470 and 480)", near(rA.available, 470) && near(rB.available, 480));
    check("a held load is listed but blocked", rC.blocked === "hold" && rC.available === 0 && near(rC.remaining, 490));
    check("another organisation sees none of it", (await D.deliverableFor(otherOrg, party.id)).length === 0);

    // ── Delivery 1: all of load A.
    const countDeliveries = async () => (await db.select().from(S.customerDeliveries).where(eq(S.customerDeliveries.orgId, orgId))).length;
    const n0 = await countDeliveries();
    check("a held load cannot be delivered", /on hold/.test(String(await refused(D.postDelivery(orgId, { partyId: party.id, date: "2026-12-21", lines: [{ batchId: C.id, lotId: k2.id, qty: 10 }] }, null)))));
    check("more than is left is refused", /only 480/.test(String(await refused(D.postDelivery(orgId, { partyId: party.id, date: "2026-12-21", lines: [{ batchId: Bl.id, lotId: k1.id, qty: 481 }] }, null)))));
    check("a bad date is refused", !!(await refused(D.postDelivery(orgId, { partyId: party.id, date: "2026-02-31", lines: [{ batchId: A.id, lotId: k1.id, qty: 10 }] }, null))));
    if (stranger) check("another customer cannot take these goods", !!(await refused(D.postDelivery(orgId, { partyId: stranger.id, date: "2026-12-21", lines: [{ batchId: A.id, lotId: k1.id, qty: 10 }] }, null))));
    check("nothing was written by the refused attempts", (await countDeliveries()) === n0 && near(Number((await lotRow(k1.id)).remainingQty), 1000));

    const d1 = await D.postDelivery(orgId, { partyId: party.id, date: "2026-12-21", ref: "GP-1", lines: [{ batchId: A.id, lotId: k1.id, qty: 470 }] }, null);
    made.deliveries.push(d1.id);
    // Lot K1: loaded 1000, loss A 30 + B 20 = 50, final 950. Delivering 470 frees 470 x 1000/950 = 494.736842.
    const l1 = await lotRow(k1.id);
    check("the lot gives up what went out plus its share of the loss", near(Number(l1.remainingQty), 1000 - 494.736842), `${l1.remainingQty}`);
    check("the hold on the lot shrinks by the same amount (so nothing stays wrongly blocked)", near(await hold(k1.id), 1000 - 494.736842));
    check("its placement was reduced to match", near(await placed(k1.id), Number(l1.remainingQty)));
    const mv = await db.select().from(S.inventoryMovements).where(and(eq(S.inventoryMovements.orgId, orgId), eq(S.inventoryMovements.refId, d1.id)));
    check("one zero-cost movement of the customer's lot was recorded", mv.length >= 1 && mv.every(m => m.movementType === "deliver_owned" && Number(m.totalCost) === 0) && near(mv.reduce((s, m) => s + Number(m.qty), 0), -494.736842));
    const list1 = (await D.listDeliveries(orgId, { partyId: party.id })).find(d => d.id === d1.id)!;
    check("it is listed with its quantity and is not invoiced", list1.status === "Posted" && near(list1.outTotal, 470) && list1.invoiced === false);

    // ── A re-run of load B, then deliver the rest of B, finish the re-run and deliver that: the lot must empty exactly.
    const re = await T.createRerun(orgId, { fromId: Bl.id, reason: "uneven", qty: 100 }, null);
    made.batches.push(re.id);
    const afterRe = (await D.deliverableFor(orgId, party.id)).find(r => r.batchId === Bl.id)!;
    check("goods sent for re-run are no longer deliverable from the original (380 left)", near(afterRe.available, 380) && near(afterRe.rerunTaken, 100));
    const d2 = await D.postDelivery(orgId, { partyId: party.id, date: "2026-12-22", lines: [{ batchId: Bl.id, lotId: k1.id, qty: 380 }] }, null);
    made.deliveries.push(d2.id);
    check("a part delivery frees 380 x 1000/950 = 400", near(Number((await lotRow(k1.id)).remainingQty), 1000 - 494.736842 - 400));
    await B.setLoadStatus(orgId, re.id, "Running"); await T.completeLoad(orgId, re.id, { inQty: 100, outQty: 98 });
    const rR = (await D.deliverableFor(orgId, party.id)).find(r => r.batchId === re.id)!;
    check("the re-run's own output becomes deliverable (98)", near(rR.available, 98));
    const d3 = await D.postDelivery(orgId, { partyId: party.id, date: "2026-12-23", lines: [{ batchId: re.id, lotId: k1.id, qty: 98 }] }, null);
    made.deliveries.push(d3.id);
    const l3 = await lotRow(k1.id);
    check("delivering the last of it empties the lot exactly (no sliver left)", near(Number(l3.remainingQty), 0, 1e-6) && l3.status === "Depleted", `${l3.remainingQty} ${l3.status}`);
    check("and nothing is left held on it", near(await hold(k1.id), 0, 1e-5));
    check("the three deliveries freed exactly what was loaded", near((await db.select().from(S.customerDeliveryLines).where(inArray(S.customerDeliveryLines.deliveryId, made.deliveries))).reduce((s, l) => s + Number(l.releasedQty), 0), 1000, 1e-5));

    // ── Our books and our own stock are untouched.
    const [cacheAfter] = await db.select({ q: S.apItems.onHandQty }).from(S.apItems).where(eq(S.apItems.id, item.id));
    const entriesAfter = await entryCount();
    check("no journal entry was posted", entriesAfter === entriesBefore, `${entriesBefore} -> ${entriesAfter}`);
    check("our own on-hand quantity of the item did not change", Number(cacheAfter.q) === Number(cacheBefore.q));

    // ── Void puts everything back; an invoiced delivery cannot be voided.
    const entry = (await db.select({ id: S.journalEntries.id }).from(S.journalEntries).where(eq(S.journalEntries.orgId, orgId)).limit(1))[0];
    if (entry) {
      // A first-pass delivery (d1): goods re-run after a first pass are not billed again, so a delivery of only those has nothing to invoice.
      const line = (await db.select().from(S.customerDeliveryLines).where(eq(S.customerDeliveryLines.deliveryId, d1.id)))[0];
      const [lk] = await db.insert(S.transactionLinks).values({ orgId, fromType: "CustomerDelivery", fromId: d1.id, fromLineId: line.id, toType: "Invoice", toId: entry.id, relation: D.DELIVERY_INVOICE_RELATION, amount: "0", qty: "470", contextEntryId: entry.id } as any).returning();
      made.links.push(lk.id);
      check("a delivery on an invoice shows as invoiced", (await D.listDeliveries(orgId, { partyId: party.id })).find(d => d.id === d1.id)?.invoiced === true);
      check("an invoiced delivery cannot be voided", /Delete that invoice first/.test(String(await refused(D.voidDelivery(orgId, d1.id)))));
      await db.delete(S.transactionLinks).where(eq(S.transactionLinks.id, lk.id)); made.links.pop();
      check("once the link is gone (invoice deleted) it is free again", (await D.listDeliveries(orgId, { partyId: party.id })).find(d => d.id === d1.id)?.invoiced === false);
    } else console.log("(no journal entry on dev to link; the invoiced-delivery guard was not exercised)");
    await D.voidDelivery(orgId, d3.id);
    const lv = await lotRow(k1.id);
    check("voiding gives the quantity back and reopens the lot", near(Number(lv.remainingQty), 105.263158, 1e-5) && lv.status === "Open", `${lv.remainingQty} ${lv.status}`);
    check("the placement is put back too", near(await placed(k1.id), Number(lv.remainingQty), 1e-5));
    check("and the hold returns with it", near(await hold(k1.id), 105.263158, 1e-5));
    check("its movement is removed", (await db.select().from(S.inventoryMovements).where(and(eq(S.inventoryMovements.orgId, orgId), eq(S.inventoryMovements.refId, d3.id)))).length === 0);
    check("a delivery cannot be voided twice", !!(await refused(D.voidDelivery(orgId, d3.id))));
    check("a voided delivery's goods are deliverable again", near((await D.deliverableFor(orgId, party.id)).find(r => r.batchId === re.id)!.available, 98));
    check("another organisation cannot see or void it", !!(await refused(D.deliveryNote(otherOrg, d1.id))) && !!(await refused(D.voidDelivery(otherOrg, d1.id))));

    const note = await D.deliveryNote(orgId, d1.id);
    check("the delivery note shows our lot, the customer's lot, the load, out, freed and loss", note.lines[0].lotNo === k1.lotNo && note.lines[0].sourceLotNo === "E2E-K1" && note.lines[0].batchNo === A.batchNo && near(note.lines[0].qtyOut, 470) && near(note.lines[0].released, 494.736842) && near(note.lines[0].loss, 24.736842));
    check("and the load's checks", Array.isArray(note.lines[0].checks));
  } finally {
    if (made.links.length) await db.delete(S.transactionLinks).where(inArray(S.transactionLinks.id, made.links)).catch(() => {});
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
