/**
 * Dev-database check of customer-owned stock and re-lotting (0159). Proves, against real tables, that goods a
 * customer owns never reach our own stock figures or our own issue planner, that a re-lot keeps value and the
 * link, and that the guards refuse what they should. Creates its own lots and receipts and removes
 * everything it made. Refuses to run against anything but the dev endpoint.
 *
 *   npx tsx scripts/_e2e_customer_stock.ts
 */
import { config as loadEnv } from "dotenv";
loadEnv({ path: ".env.local", quiet: true });
if (!process.env.DATABASE_URL && process.env.DATABASE_URL_UNPOOLED) process.env.DATABASE_URL = process.env.DATABASE_URL_UNPOOLED;

let failed = 0;
const check = (name: string, pass: boolean, detail = "") => { console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? "  - " + detail : ""}`); if (!pass) failed++; };
const refused = async (p: Promise<unknown>) => p.then(() => null, (e: any) => String(e?.message ?? e));

async function main() {
  if (!process.env.DATABASE_URL?.includes("ep-ancient-math-ab44z2jn")) throw new Error("Refusing to run: not the dev endpoint");
  const { db } = await import("../db");
  const S = await import("../db/schema");
  const { and, eq, inArray, or, sql } = await import("drizzle-orm");
  const V = await import("../lib/inventory/valuation");
  const O = await import("../lib/dyeing/owned-stock-server");
  const A = await import("../lib/inventory/adjustments");
  const { kindOf } = await import("../lib/inventory/item-kinds");

  const stockable = (await db.select().from(S.apItems)).filter(i => kindOf(i.productType).tracked);
  let orgId = "", item: (typeof stockable)[number] | undefined, customerId = "", customerName = "";
  for (const it of stockable) {
    const [c] = await db.select().from(S.parties).where(and(eq(S.parties.orgId, it.orgId), eq(S.parties.partyType, "customer"))).limit(1);
    if (c) { orgId = it.orgId; item = it; customerId = c.id; customerName = c.name; break; }
  }
  if (!item) throw new Error("No org on dev with a stocked item and a customer");
  console.log(`org ${orgId} · item ${item.name} (${item.productType}) · customer ${customerName}`);

  const lotIds: string[] = [];
  const receiptIds: string[] = [];
  const stamp = Date.now();
  const cache = async () => {
    const [r] = await db.select({ q: S.apItems.onHandQty, v: S.apItems.invValue }).from(S.apItems).where(eq(S.apItems.id, item!.id));
    return { q: Number(r.q ?? 0), v: Number(r.v ?? 0) };
  };
  const costInfo: any = { id: item.id, name: item.name, productType: item.productType, baseUom: item.baseUom, tracked: true, lotTracked: false,
    assetAccountId: null, cogsAccountId: null, incomeAccountId: null, expenseAccountId: null, unitCost: null, accounts: null, canBeSold: true, canBePurchased: true };

  try {
    const base = await cache();

    // ── own stock: 10 units at cost 2 ──
    const ownLot = await V.commitReceipt(orgId, { itemId: item.id, qty: 10, unitCost: 2, productType: item.productType, receivedDate: "2026-12-01", refType: "E2E", refId: crypto.randomUUID(), locationId: null });
    lotIds.push(ownLot);
    const afterOwn = await cache();
    check("own lot raises the cached quantity and value", Math.abs(afterOwn.q - base.q - 10) < 1e-6 && Math.abs(afterOwn.v - base.v - 20) < 1e-3, JSON.stringify(afterOwn));

    // ── customer receipt: 140 units, two lots ──
    const rc = await O.postClientReceipt(orgId, {
      partyId: customerId, receivedDate: "2026-12-21", clientRef: `E2E-DN-${stamp}`,
      lines: [
        { itemId: item.id, qty: 100, sourceLotNo: `C-A-${stamp}`, packageCount: 4, grossQty: 101.5, altQty: 420, altUom: "m", descriptor: "test quality" },
        { itemId: item.id, qty: 40, sourceLotNo: `C-B-${stamp}` },
      ],
    }, null);
    receiptIds.push(rc.id);
    for (const l of rc.lots) lotIds.push(l.id);
    check("receipt created two owned lots with internal numbers", rc.lots.length === 2 && rc.lots.every(l => !!l.lotNo), rc.lots.map(l => l.lotNo).join(","));
    const afterRc = await cache();
    check("customer goods leave the item's cached quantity and value untouched", Math.abs(afterRc.q - afterOwn.q) < 1e-6 && Math.abs(afterRc.v - afterOwn.v) < 1e-3, JSON.stringify(afterRc));
    const owned = await db.select().from(S.inventoryLots).where(inArray(S.inventoryLots.id, rc.lots.map(l => l.id)));
    check("owned lots carry the owner, zero cost and the customer's lot number", owned.every(l => l.ownerPartyId === customerId && Number(l.unitCost) === 0 && !!l.sourceLotNo));
    const gl = await db.select({ id: S.journalEntries.id }).from(S.journalEntries).where(and(eq(S.journalEntries.orgId, orgId), eq(S.journalEntries.sourceId, rc.id)));
    check("no journal entry was posted for the receipt", gl.length === 0);

    // ── the issue planner never sees customer goods ──
    const planOwn = await V.planIssue(orgId, costInfo, 5);
    check("own issue draws only our lot", planOwn.picks.every(p => p.lotId === ownLot) && Math.abs(planOwn.totalCost - 10) < 1e-6);
    const over = await refused(V.planIssue(orgId, costInfo, 20));
    check("own issue of 20 is refused although 140 of customer goods sit there", !!over && /only 10/.test(over), over ?? "");
    const planOwner = await V.planIssue(orgId, costInfo, 30, { forOwnerId: customerId });
    check("an owner-aware issue draws that customer's lots at zero cost", planOwner.picks.length > 0 && planOwner.picks.every(p => rc.lots.some(l => l.id === p.lotId)) && planOwner.totalCost === 0);
    const planWrong = await refused(V.planIssue(orgId, costInfo, 1, { forOwnerId: "00000000-0000-0000-0000-000000000000" }));
    check("another customer's name finds nothing", !!planWrong, planWrong ?? "");

    // ── guards ──
    const dup = await refused(O.postClientReceipt(orgId, { partyId: customerId, receivedDate: "2026-12-21", clientRef: `e2e-dn-${stamp}`, lines: [{ itemId: item.id, qty: 1, sourceLotNo: `Z-${stamp}` }] }, null));
    check("the same customer delivery reference is refused (case-insensitive)", !!dup && /already received/.test(dup), dup ?? "");
    const wd = await refused(A.writeDownLot(orgId, { date: "2026-12-21", lotId: rc.lots[0].id, newUnitCost: 0, reason: "Other" }, null));
    check("a customer lot cannot be written down", !!wd && /belongs to a customer/.test(wd), wd ?? "");
    const ct = await refused(A.postStockCount(orgId, { date: "2026-12-21", lines: [{ lotId: rc.lots[0].id, countedQty: 99 }] } as any, null));
    check("a customer lot cannot be counted into our books", !!ct && /belongs to a customer/.test(ct), ct ?? "");
    const lotsList = await A.lotsForItem(orgId, item.id);
    check("count and write-down pickers list only our own lots", lotsList.every(l => !rc.lots.some(x => x.id === l.id)));

    // ── re-lot a customer lot: 100 -> 40 + 60 ──
    const bad = await refused(O.relotLot(orgId, { lotId: rc.lots[0].id, date: "2026-12-21", targets: [{ qty: 70 }, { qty: 40 }] }, null));
    check("moving more than the lot holds is refused", !!bad && /Only 100/.test(bad), bad ?? "");
    const rl = await O.relotLot(orgId, { lotId: rc.lots[0].id, date: "2026-12-21", reason: "e2e split", targets: [{ qty: 40 }, { qty: 60 }] }, null);
    for (const l of rl.lots) lotIds.push(l.id);
    const src = (await db.select().from(S.inventoryLots).where(eq(S.inventoryLots.id, rc.lots[0].id)))[0];
    const news = await db.select().from(S.inventoryLots).where(inArray(S.inventoryLots.id, rl.lots.map(l => l.id)));
    check("source lot is emptied and closed", Number(src.remainingQty) === 0 && src.status === "Depleted");
    check("new lots keep the owner, zero cost and the customer's lot number", news.length === 2 && news.every(n => n.ownerPartyId === customerId && Number(n.unitCost) === 0 && n.sourceLotNo === src.sourceLotNo));
    check("quantities add up to what was moved", Math.abs(news.reduce((s, n) => s + Number(n.remainingQty), 0) - 100) < 1e-6);
    check("new lots keep the original's received date (FIFO age)", news.every(n => n.receivedDate === src.receivedDate));
    const lin = await O.lotLineage(orgId, rl.lots[0].id);
    check("lineage shows where each new lot came from", lin.cameFrom.length === 1 && lin.cameFrom[0].lotId === rc.lots[0].id);
    const fwd = await O.lotLineage(orgId, rc.lots[0].id);
    check("and where the original went", fwd.wentTo.length === 2);
    const ids = rl.lots.map(l => l.id);
    const place: any = await db.execute(sql`select coalesce(sum(qty::numeric),0) as q from inventory_lot_locations where lot_id in (${sql.join(ids.map(id => sql`${id}`), sql`, `)})`);
    const placed = Number((place.rows ?? place)[0]?.q ?? 0);
    check("the new lots are placed at a location", Math.abs(placed - 100) < 1e-6, String(placed));
    const voidBlocked = await refused(O.voidClientReceipt(orgId, rc.id));
    check("a receipt whose lot was converted cannot be voided", !!voidBlocked && /converted/.test(voidBlocked), voidBlocked ?? "");

    // ── two conversions of the same lot at once: only one may win ──
    const rcR = await O.postClientReceipt(orgId, { partyId: customerId, receivedDate: "2026-12-21", lines: [{ itemId: item.id, qty: 50, sourceLotNo: `R-${stamp}` }] }, null);
    receiptIds.push(rcR.id); lotIds.push(...rcR.lots.map(l => l.id));
    const race = await Promise.allSettled([
      O.relotLot(orgId, { lotId: rcR.lots[0].id, date: "2026-12-21", targets: [{ qty: 50 }] }, null),
      O.relotLot(orgId, { lotId: rcR.lots[0].id, date: "2026-12-21", targets: [{ qty: 50 }] }, null),
    ]);
    for (const r of race) if (r.status === "fulfilled") lotIds.push(...r.value.lots.map(l => l.id));
    check("two simultaneous conversions of one lot: exactly one succeeds", race.filter(r => r.status === "fulfilled").length === 1, race.map(r => r.status).join(","));
    const rLots = await db.select().from(S.inventoryLots).where(and(eq(S.inventoryLots.orgId, orgId), eq(S.inventoryLots.ownerPartyId, customerId), eq(S.inventoryLots.sourceLotNo, `R-${stamp}`)));
    check("the customer's goods were not duplicated", Math.abs(rLots.reduce((s, l) => s + Number(l.remainingQty), 0) - 50) < 1e-6);
    const dupNo = await refused(O.relotLot(orgId, { lotId: ownLot, date: "2026-12-21", targets: [{ qty: 1, lotNo: rc.lots[1].lotNo! }] }, null));
    check("a typed lot number that already exists is refused up front", !!dupNo && /already exists/.test(dupNo), dupNo ?? "");

    // ── re-lot our own lot: value conserved ──
    const beforeOwnRelot = await cache();
    const rl2 = await O.relotLot(orgId, { lotId: ownLot, date: "2026-12-21", reason: "internal lots", targets: [{ qty: 4 }] }, null);
    for (const l of rl2.lots) lotIds.push(l.id);
    const own2 = (await db.select().from(S.inventoryLots).where(eq(S.inventoryLots.id, rl2.lots[0].id)))[0];
    const ownSrc = (await db.select().from(S.inventoryLots).where(eq(S.inventoryLots.id, ownLot)))[0];
    const afterOwnRelot = await cache();
    check("our own lot converted: new lot keeps cost, source keeps the rest", Number(own2.unitCost) === 2 && !own2.ownerPartyId && Number(ownSrc.remainingQty) === 6, `${own2.unitCost} / ${ownSrc.remainingQty}`);
    check("value and quantity are conserved by a re-lot", Math.abs(afterOwnRelot.q - beforeOwnRelot.q) < 1e-6 && Math.abs(afterOwnRelot.v - beforeOwnRelot.v) < 1e-3, `${JSON.stringify(beforeOwnRelot)} -> ${JSON.stringify(afterOwnRelot)}`);
    const ownGl = await db.select({ id: S.journalEntries.id }).from(S.journalEntries).where(and(eq(S.journalEntries.orgId, orgId), eq(S.journalEntries.sourceId, rl2.relotId)));
    check("a re-lot posts nothing to the ledger", ownGl.length === 0);

    // ── void an untouched receipt ──
    const rc2 = await O.postClientReceipt(orgId, { partyId: customerId, receivedDate: "2026-12-21", lines: [{ itemId: item.id, qty: 7, sourceLotNo: `V-${stamp}` }] }, null);
    receiptIds.push(rc2.id); lotIds.push(...rc2.lots.map(l => l.id));
    await O.voidClientReceipt(orgId, rc2.id);
    const gone = await db.select({ id: S.inventoryLots.id }).from(S.inventoryLots).where(inArray(S.inventoryLots.id, rc2.lots.map(l => l.id)));
    const [hdr] = await db.select({ s: S.clientReceipts.status }).from(S.clientReceipts).where(eq(S.clientReceipts.id, rc2.id));
    check("an untouched receipt voids: lots removed, document marked void", gone.length === 0 && hdr.s === "Void");
  } finally {
    if (lotIds.length) {
      await db.delete(S.lotRelots).where(and(eq(S.lotRelots.orgId, orgId), or(inArray(S.lotRelots.fromLotId, lotIds), inArray(S.lotRelots.toLotId, lotIds))));
      await db.delete(S.inventoryMovements).where(and(eq(S.inventoryMovements.orgId, orgId), inArray(S.inventoryMovements.lotId, lotIds)));
      await db.delete(S.inventoryLots).where(and(eq(S.inventoryLots.orgId, orgId), inArray(S.inventoryLots.id, lotIds)));
    }
    if (receiptIds.length) await db.delete(S.clientReceipts).where(inArray(S.clientReceipts.id, receiptIds));
    await V.recalcItemCache(orgId, item.id);
    console.log("cleaned up");
  }
  console.log(failed ? `\n${failed} CHECK(S) FAILED` : "\nALL CHECKS PASSED");
  process.exit(failed ? 1 : 0);
}

main().catch(e => { console.error(e); process.exit(1); });
