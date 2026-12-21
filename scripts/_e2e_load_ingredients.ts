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
  const own = async (item: typeof A, qty: number, cost: number) => {
    const id = await V.commitReceipt(orgId, { itemId: item!.id, qty, unitCost: cost, productType: item!.productType, lotNo: null, sourceType: "adjustment", receivedDate: "2000-01-01", refType: "E2E", refId: crypto.randomUUID(), entryId: null, createdBy: null, note: "e2e ingredient stock", locationId: null } as any);
    made.lots.push(id); return id;
  };

  try {
    // Own stock: dye B 2 kg at 40; item A (also the customer's fabric below) 10 kg at 2.50. A customer lot of A, 400 kg, free.
    const dyeLot = await own(Bi, 2, 40);
    const saltLot = await own(A, 10, 2.5);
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

    check("a load that is not finished is refused", /Finish the load first/.test(String(await refused(L.consumeLoadIngredients(orgId, L1.id, null)))));
    check("the screen's view says why", (await L.ingredientsFor(orgId, L1.id)).blocker?.includes("Finish the load first") === true);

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

    // The formula is corrected to what is in stock (4 kg of our salt lot is left) and the retry works: 0.5 x 40 + 4 x 2.50 = 30.00.
    await snapshot(L2.id, 4);
    const r2 = await L.consumeLoadIngredients(orgId, L2.id, null);
    if (r2.entryId) made.entries.push(r2.entryId);
    check("the retry succeeds at 30.00", near(r2.cost, 30, 0.005), `${r2.cost}`);
    check("it used our own salt lot up (0 left) and none of the customer's", near(await lotRem(saltLot), 0, 1e-4) && near(await lotRem(ownedLot), 400, 1e-4));

    // The report carries the cost and the cost per unit out, for this machine only (the two loads: 190 + 188 out).
    const rep = await R.loadReports(orgId, day(-1), day(1));
    const m = rep.machines.find(r => r.key === wc.id)!;
    check("the report: 65.00 of ingredients over 378 out (0.1720 per kg)", near(m.ingredientCost, 65, 0.01) && near(m.costPerUnit, 65 / 378, 1e-3), `${m.ingredientCost} / ${m.costPerUnit}`);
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
