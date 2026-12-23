/**
 * Dev-database check of using up a finished load's dyes and chemicals. Proves, with real stock and a real ledger entry, that: a load is
 * refused until it is finished; finishing uses up exactly the frozen quantities from OUR OWN stock at lot cost and posts a balanced entry
 * (cost in, stock out); a CUSTOMER's lot of the very same item is never touched; a second use is refused; a shortage is refused in words
 * before anything is claimed or written, and finishing still stands; once stock arrives the retry succeeds; the report shows the cost and
 * the cost per unit out. Creates its own data and removes it. Dev endpoint only.
 *
 *   npx tsx scripts/_e2e_load_ingredients.ts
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
  const L = await import("../lib/accounting/load-ingredients");
  const V = await import("../lib/inventory/valuation");
  const { deleteEntry } = await import("../lib/inventory/void");
  const { kindOf } = await import("../lib/inventory/item-kinds");
  const { dimensionOf } = await import("../lib/inventory/uom");

  // An organisation with a customer and two stocked, weight-measured items whose accounts are all mapped.
  const all = (await db.select().from(S.apItems)).filter(i => kindOf(i.productType).tracked && i.baseUom === "kg" && dimensionOf(i.baseUom) === "mass");
  let orgId = "", A: (typeof all)[number] | undefined, Bi: (typeof all)[number] | undefined, party: typeof S.parties.$inferSelect | undefined;
  for (const it of all) {
    const same = all.filter(x => x.orgId === it.orgId);
    if (same.length < 2) continue;
    const ps = await db.select().from(S.parties).where(and(eq(S.parties.orgId, it.orgId), eq(S.parties.partyType, "customer")));
    if (!ps.length) continue;
    try {
      const info = await V.loadItemCostInfo(it.orgId, same.slice(0, 2).map(x => x.id));
      if (same.slice(0, 2).every(x => info.get(x.id)?.assetAccountId && info.get(x.id)?.cogsAccountId)) { orgId = it.orgId; A = same[0]; Bi = same[1]; party = ps[0]; break; }
    } catch { /* unmapped group: try the next organisation */ }
  }
  if (!A || !Bi || !party) { console.log("Need an organisation with a customer and two mapped, kg-measured stocked items on dev; nothing to check."); return; }

  const tag = Date.now().toString(36);
  const made = { wcs: [] as string[], batches: [] as string[], entries: [] as string[], lots: [] as string[], receipts: [] as string[] };
  const onHand = async (id: string) => { const [r] = await db.select({ q: S.apItems.onHandQty }).from(S.apItems).where(eq(S.apItems.id, id)); return Number(r.q ?? 0); };
  const lotRem = async (id: string) => { const [r] = await db.select({ q: S.inventoryLots.remainingQty }).from(S.inventoryLots).where(eq(S.inventoryLots.id, id)); return Number(r.q ?? 0); };
  const moves = async (refId: string) => {
    const r = (await db.execute(sql`select count(*)::int n from inventory_movements where org_id = ${orgId} and ref_type = 'ProcessLoad' and ref_id = ${refId}`)) as any;
    return Number((r.rows ?? r)[0].n);
  };
  const own = async (item: typeof A, qty: number, cost: number, date = "2000-01-01") => {
    const id = await V.commitReceipt(orgId, { itemId: item!.id, qty, unitCost: cost, productType: item!.productType, lotNo: null, sourceType: "adjustment", receivedDate: date, refType: "E2E", refId: crypto.randomUUID(), entryId: null, createdBy: null, note: "e2e ingredient stock", locationId: null } as any);
    made.lots.push(id); return id;
  };

  try {
    // Own stock: dye B 2 kg at 40; item A (also the customer's fabric below) 10 kg at 2.50. A customer lot of A, 400 kg, free.
    const dyeLot = await own(Bi, 2, 40);
    const saltLot = await own(A, 10, 2.5);
    const saltLot2 = await own(A, 10, 3, "2000-02-01");   // a second salt lot, dearer, that FIFO would only reach after the first
    const rc = await O.postClientReceipt(orgId, { partyId: party.id, receivedDate: "2026-12-10", clientRef: `E2E-ING-${tag}`, lines: [{ itemId: A.id, qty: 400, sourceLotNo: `E2E-ING-${tag}` }] } as any, null);
    made.receipts.push(rc.id); made.lots.push(rc.lots[0].id);
    const ownedLot = rc.lots[0].id;
    const [wc] = await db.insert(S.workCentres).values({ orgId, name: `E2E-ING-${tag}`, labourRate: "0", overheadRate: "0", loadUom: "kg", maxLoad: "500" } as any).returning();
    made.wcs.push(wc.id);
    const planned = await B.createLoads(orgId, { lotIds: [ownedLot], loads: [{ workCentreId: wc.id, qty: 200 }, { workCentreId: wc.id, qty: 200 }] }, null);
    made.batches.push(...planned.loads.map(l => l.id));
    const [L1, L2] = planned.loads;
    const snapshot = (id: string, saltQty: number) => db.update(S.processBatches).set({
      formulaId: crypto.randomUUID(), formulaSnapshot: { formulaId: "e2e", code: "E2E", version: 1, name: "E2E formula", loadQty: 200, loadUom: "kg", mediumRatio: null, mediumLitres: null, takenAt: new Date().toISOString(), lines: [
        { itemId: Bi!.id, itemName: Bi!.name, step: null, basis: "pct_weight", amount: 0, unit: null, sortOrder: 0, qty: 0.5, baseUom: "kg", note: null },
        { itemId: A!.id, itemName: A!.name, step: null, basis: "pct_weight", amount: 0, unit: null, sortOrder: 1, qty: saltQty, baseUom: "kg", note: null },
      ] } as any,
    }).where(eq(S.processBatches.id, id));
    await snapshot(L1.id, 6);
    await snapshot(L2.id, (await onHand(A.id)) + 1);   // one kg more of item A than we own, in total: a shortage whatever else is on hand

    const dyeBefore = await onHand(Bi.id), saltBefore = await onHand(A.id);

    check("a load that is not finished is refused", /Finish the batch first/.test(String(await refused(L.consumeLoadIngredients(orgId, L1.id, null)))));
    check("the screen's view says why", (await L.ingredientsFor(orgId, L1.id)).blocker?.includes("Finish the batch first") === true);

    await B.setLoadStatus(orgId, L1.id, "Running"); await T.completeLoad(orgId, L1.id, { inQty: 200, outQty: 190 });
    const r1 = await L.consumeLoadIngredients(orgId, L1.id, null);
    if (r1.entryId) made.entries.push(r1.entryId);
    check("cost is 0.5 kg x 40 + 6 kg x 2.50 = 35.00", near(r1.cost, 35, 0.005), `${r1.cost}`);
    check("our dye stock is down 0.5 kg and our salt stock down 6 kg", near(await onHand(Bi.id), dyeBefore - 0.5, 1e-4) && near(await onHand(A.id), saltBefore - 6, 1e-4), `${await onHand(Bi.id)} / ${await onHand(A.id)}`);
    check("the lots came down: dye lot 1.5, own salt lot 4", near(await lotRem(dyeLot), 1.5, 1e-4) && near(await lotRem(saltLot), 4, 1e-4));
    check("the CUSTOMER's lot of the same item was not touched (still 400, none used up)", near(await lotRem(ownedLot), 400, 1e-4));
    const [e] = await db.select().from(S.journalEntries).where(eq(S.journalEntries.id, r1.entryId!));
    const lines = await db.select().from(S.journalLines).where(eq(S.journalLines.entryId, r1.entryId!));
    const dr = lines.reduce((s, l) => s + Number(l.debit ?? 0), 0), cr = lines.reduce((s, l) => s + Number(l.credit ?? 0), 0);
    check("one balanced entry of 35.00, source ProcessLoad", e?.sourceType === "ProcessLoad" && near(dr, 35, 0.005) && near(cr, 35, 0.005), `${e?.sourceType} ${dr}/${cr}`);
    const [b1] = await db.select().from(S.processBatches).where(eq(S.processBatches.id, L1.id));
    check("the load records it: consumed, cost 35.0000, the entry", !!b1.consumedAt && near(Number(b1.ingredientCost), 35, 0.005) && b1.consumptionEntryId === r1.entryId);
    check("two stock movements (one per item) point at the load", (await moves(L1.id)) === 2);
    const v = await L.ingredientsFor(orgId, L1.id);
    check("the screen's view shows it used up with its cost and entry number", v.consumed && near(v.cost, 35, 0.005) && !!v.docNumber, `${v.docNumber}`);

    const before2 = await moves(L1.id);
    check("using it up a second time is refused", /already been used up/.test(String(await refused(L.consumeLoadIngredients(orgId, L1.id, null)))));
    check("and moved nothing", (await moves(L1.id)) === before2 && near(await onHand(A.id), saltBefore - 6, 1e-4));

    // Load 2 needs 6 kg of salt; only 4 are ours (the customer's 400 must not be offered).
    await B.setLoadStatus(orgId, L2.id, "Running");
    const fin = await T.completeLoad(orgId, L2.id, { inQty: 200, outQty: 188 });
    const auto = await L.consumeOnFinish(orgId, L2.id, null);
    check("finishing a load with short stock still stands", fin.status === "Done");
    check("a shortage is refused in words, not thrown, and not claimed", auto != null && auto.posted === false && !!auto.reason, JSON.stringify(auto));
    const [b2] = await db.select().from(S.processBatches).where(eq(S.processBatches.id, L2.id));
    check("nothing was claimed or posted for it", b2.consumedAt == null && b2.consumptionEntryId == null && (await moves(L2.id)) === 0);
    check("the short stock was not made up from the customer's lot", near(await lotRem(ownedLot), 400, 1e-4) && near(await onHand(A.id), saltBefore - 6, 1e-4));
    const v2 = await L.ingredientsFor(orgId, L2.id);
    check("the screen's view names the shortfall (salt short by at least 1)", v2.canConsume && v2.lines.some(l => l.itemId === A!.id && l.short >= 1 - 1e-4), JSON.stringify(v2.lines.map(l => l.short)));

    // The formula is corrected to 4 kg of salt. WEIGHING: the operator actually took 3.5 kg, from the DEARER lot (not the one FIFO would reach first).
    await snapshot(L2.id, 4);
    const w = (itemId: string, picks: { lotId: string; qty: number }[]) => [{ itemId, picks }];
    check("a customer's lot cannot be weighed as an ingredient", /belongs to a customer/.test(String(await refused(L.saveWeighing(orgId, L2.id, w(A.id, [{ lotId: ownedLot, qty: 1 }]))))));
    check("a lot of another item cannot be weighed for this one", /not a lot of that item/.test(String(await refused(L.saveWeighing(orgId, L2.id, w(A.id, [{ lotId: dyeLot, qty: 0.1 }]))))));
    check("more than a lot has free is refused", /has only/.test(String(await refused(L.saveWeighing(orgId, L2.id, w(A.id, [{ lotId: saltLot2, qty: 9999 }]))))));
    check("an item that is not on the formula is refused", /not on this batch/.test(String(await refused(L.saveWeighing(orgId, L2.id, w(crypto.randomUUID(), [{ lotId: saltLot2, qty: 1 }]))))));
    check("nothing was saved by the refusals", ((await db.select().from(S.processBatches).where(eq(S.processBatches.id, L2.id)))[0].ingredientActuals ?? null) === null);

    const saved = await L.saveWeighing(orgId, L2.id, w(A.id, [{ lotId: saltLot2, qty: 3.5 }]));
    check("saving what was weighed answers with the variance (-12.5 %, well off the plan)", saved.saved === 1 && near(saved.lines[0].variance.pct, -12.5, 0.01) && saved.lines[0].variance.warn === true, JSON.stringify(saved.lines[0].variance));
    const v3 = await L.ingredientsFor(orgId, L2.id);
    const saltLine = v3.lines.find(l => l.itemId === A!.id)!;
    check("the screen's view shows what was weighed, its variance and the lots on offer (own only)", saltLine.weighed?.qty === 3.5 && saltLine.lots.some(l => l.lotId === saltLot2) && !saltLine.lots.some(l => l.lotId === ownedLot));
    const r2 = await L.consumeLoadIngredients(orgId, L2.id, null);
    if (r2.entryId) made.entries.push(r2.entryId);
    check("using it up takes what was weighed: 0.5 x 40 + 3.5 x 3.00 = 30.50", near(r2.cost, 30.5, 0.005), `${r2.cost}`);
    check("from the lot the operator took: dearer salt lot 6.5 left, the first lot untouched (4)", near(await lotRem(saltLot2), 6.5, 1e-4) && near(await lotRem(saltLot), 4, 1e-4), `${await lotRem(saltLot2)} / ${await lotRem(saltLot)}`);
    check("and none of the customer's", near(await lotRem(ownedLot), 400, 1e-4));
    const used = r2.items.find(i => i.itemName === A!.name)!;
    check("the result carries planned 4, used 3.5 and the variance", used.planned === 4 && used.qty === 3.5 && used.variance.warn === true);
    check("what was weighed can no longer change once used up", /already been used up/.test(String(await refused(L.saveWeighing(orgId, L2.id, w(A.id, [{ lotId: saltLot2, qty: 1 }]))))));

    // The report carries the cost and the cost per unit out, for this machine only (the two loads: 190 + 188 out).
    const rep = await R.loadReports(orgId, day(-1), day(1));
    const m = rep.machines.find(r => r.key === wc.id)!;
    check("the report: 65.50 of ingredients over 378 out (0.1733 per kg)", near(m.ingredientCost, 65.5, 0.01) && near(m.costPerUnit, 65.5 / 378, 1e-3), `${m.ingredientCost} / ${m.costPerUnit}`);

    // A drained bath (still Running) books what was added at the bath, formula or not.
    const extra = await B.createLoads(orgId, { lotIds: [ownedLot], loads: [{ workCentreId: made.wcs[0], qty: 1 }] }, null).catch(() => null);
    const bath = extra ? extra.loads[0].id : (await db.insert(S.processBatches).values({ orgId, workCentreId: made.wcs[0], plannedQty: "1", status: "Planned" } as any).returning({ id: S.processBatches.id }))[0].id;
    made.batches.push(bath);
    await db.update(S.processBatches).set({ status: "Running", formulaId: null, formulaSnapshot: null, drainedAt: new Date(), additions: [{ itemId: A.id, itemName: A.name, qty: 1, baseUom: "kg", note: null, at: new Date().toISOString() }] } as any).where(eq(S.processBatches.id, bath));
    const before = await onHand(A.id);
    const up = await L.consumeOnFinish(orgId, bath, null);
    const [bb] = await db.select().from(S.processBatches).where(eq(S.processBatches.id, bath));
    if (bb.consumptionEntryId) made.entries.push(bb.consumptionEntryId);
    check("a top-up is used up and booked when the bath is drained", up?.posted === true && !!bb.consumptionEntryId && near(await onHand(A.id), before - 1, 1e-4), JSON.stringify(up));
    check("and finishing later does not use it twice", (await L.consumeOnFinish(orgId, bath, null)) === null);

    // Weighed AND topped up: both leave stock.
    const [b3] = await db.insert(S.processBatches).values({ orgId, workCentreId: made.wcs[0], plannedQty: "1", status: "Planned" } as any).returning({ id: S.processBatches.id });
    made.batches.push(b3.id);
    await snapshot(b3.id, 1);
    await L.saveWeighing(orgId, b3.id, [{ itemId: A.id, picks: [{ lotId: saltLot2, qty: 1 }] }]);
    await db.update(S.processBatches).set({ status: "Running", drainedAt: new Date(), additions: [{ itemId: A.id, itemName: A.name, qty: 2, baseUom: "kg", note: null, at: new Date().toISOString() }] } as any).where(eq(S.processBatches.id, b3.id));
    const salt = await onHand(A.id);
    const both = await L.consumeOnFinish(orgId, b3.id, null);
    const [bb3] = await db.select().from(S.processBatches).where(eq(S.processBatches.id, b3.id));
    if (bb3.consumptionEntryId) made.entries.push(bb3.consumptionEntryId);
    check("weighed 1 kg plus a 2 kg top-up takes 3 kg of salt", both?.posted === true && near(await onHand(A.id), salt - 3, 1e-4), `${JSON.stringify(both)} ${salt - (await onHand(A.id))}`);
  } finally {
    // Unwind in the order it was made: the consumption entries and their issues, then our receipts, then the rest.
    if (made.batches.length) {
      const rec = await db.select({ e: S.processBatches.consumptionEntryId }).from(S.processBatches).where(inArray(S.processBatches.id, made.batches)).catch(() => []);
      for (const r of rec) if (r.e && !made.entries.includes(r.e)) made.entries.push(r.e);
    }
    for (const id of made.entries) { try { await V.reverseInventoryByEntry(orgId, id); await deleteEntry(orgId, id); } catch (e: any) { console.log("cleanup entry:", e?.message); } }
    if (made.batches.length) await db.delete(S.processBatches).where(inArray(S.processBatches.id, made.batches)).catch(() => {});
    if (made.wcs.length) await db.delete(S.workCentres).where(inArray(S.workCentres.id, made.wcs)).catch(() => {});
    if (made.lots.length) await db.delete(S.inventoryMovements).where(inArray(S.inventoryMovements.lotId, made.lots)).catch(() => {});
    if (made.lots.length) await db.delete(S.inventoryLots).where(inArray(S.inventoryLots.id, made.lots)).catch(() => {});
    if (made.receipts.length) await db.delete(S.clientReceipts).where(inArray(S.clientReceipts.id, made.receipts)).catch(() => {});
    for (const id of [A?.id, Bi?.id]) if (id) await V.recalcItemCache(orgId, id).catch(() => {});
  }
  console.log(failed ? `\n${failed} CHECK(S) FAILED` : "\nALL CHECKS PASSED");
  process.exit(failed ? 1 : 0);
}
main().catch(e => { console.error(e); process.exit(1); });
