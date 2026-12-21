/**
 * Dev-database check of merging lots (many lots into one). Proves, against real tables, that a merge costs the
 * new lot at the weighted average, takes the earliest expiry and age, conserves value, posts no ledger entry,
 * keeps full lineage, never mixes owners, respects quantity held by loads, and cannot be run twice at once.
 * Creates its own data and removes it. Refuses to run against anything but the dev endpoint.
 *
 *   npx tsx scripts/_e2e_lot_merge.ts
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
  const B = await import("../lib/dyeing/batches-server");
  const M = await import("../lib/dyeing/merge-server");
  const { kindOf } = await import("../lib/inventory/item-kinds");

  // Raw Material / Stock Item first: only those honour a typed lot number (Finished Product and WIP always get a generated one).
  const rank = (t: string) => (["RawMaterial", "StockItem"].includes(kindOf(t).kind) ? 0 : 1);
  const stockable = (await db.select().from(S.apItems)).filter(i => kindOf(i.productType).tracked).sort((x, y) => rank(x.productType) - rank(y.productType));
  let orgId = "", item: (typeof stockable)[number] | undefined, customerId = "";
  for (const it of stockable) {
    const [c] = await db.select().from(S.parties).where(and(eq(S.parties.orgId, it.orgId), eq(S.parties.partyType, "customer"))).limit(1);
    if (c) { orgId = it.orgId; item = it; customerId = c.id; break; }
  }
  if (!item) throw new Error("No org on dev with a stocked item and a customer");
  console.log(`org ${orgId} · item ${item.name}`);

  const stamp = Date.now();
  // Ends in a letter: the shared number series parses a trailing number into a 32-bit integer, so a long digit suffix would overflow it.
  const typedNo = `E2E-${stamp.toString(36)}-Z`;
  const lotIds: string[] = [], receiptIds: string[] = [], wcIds: string[] = [];
  const recv = (qty: number, unitCost: number, receivedDate: string, expiryDate: string | null) =>
    V.commitReceipt(orgId, { itemId: item!.id, qty, unitCost, productType: item!.productType, receivedDate, expiryDate, refType: "E2E", refId: crypto.randomUUID(), locationId: null } as any);
  const lot = async (id: string) => (await db.select().from(S.inventoryLots).where(eq(S.inventoryLots.id, id)))[0];
  const journals = async () => (await db.select({ n: sql<number>`count(*)` }).from(S.journalEntries).where(eq(S.journalEntries.orgId, orgId)))[0].n;

  try {
    // ── weighted average cost, earliest expiry, earliest age ──
    const a = await recv(100, 2, "2026-02-01", "2027-03-01");
    const b = await recv(300, 4, "2026-01-05", "2027-01-15");
    lotIds.push(a, b);
    await V.recalcItemCache(orgId, item.id);
    const before = Number((await db.select().from(S.apItems).where(eq(S.apItems.id, item.id)))[0].invValue);
    const j0 = await journals();

    const r = await M.mergeLots(orgId, { date: "2026-12-21", lotNo: typedNo, reason: "e2e", sources: [{ lotId: a, qty: 100 }, { lotId: b, qty: 300 }] }, null);
    lotIds.push(r.lot.id);
    const m = await lot(r.lot.id);
    check("the new lot holds the total quantity", Number(m.remainingQty) === 400 && Number(m.origQty) === 400);
    check("cost is the weighted average: (100x2 + 300x4) / 400 = 3.50", Math.abs(Number(m.unitCost) - 3.5) < 1e-6, String(m.unitCost));
    check("expiry is the earliest of the sources", String(m.expiryDate).slice(0, 10) === "2027-01-15", String(m.expiryDate));
    check("the lot keeps the age of its oldest part", String(m.receivedDate).slice(0, 10) === "2026-01-05", String(m.receivedDate));
    check("the typed lot number was used", m.lotNo === typedNo, String(m.lotNo));
    check("both sources are now depleted", (await lot(a)).status === "Depleted" && (await lot(b)).status === "Depleted");
    const rel = await db.select().from(S.lotRelots).where(and(eq(S.lotRelots.orgId, orgId), eq(S.lotRelots.toLotId, r.lot.id)));
    check("lineage: one link from each source to the new lot", rel.length === 2 && new Set(rel.map(x => x.fromLotId)).size === 2 && rel.every(x => x.relotNo === r.relotNo));
    const outs = await db.select().from(S.inventoryMovements).where(and(eq(S.inventoryMovements.orgId, orgId), eq(S.inventoryMovements.refId, r.relotId), eq(S.inventoryMovements.movementType, "relot_out")));
    check("each source has a relot_out movement at its own cost", outs.length >= 2 && outs.some(o => Number(o.unitCost) === 2) && outs.some(o => Number(o.unitCost) === 4));
    await V.recalcItemCache(orgId, item.id);
    const after = Number((await db.select().from(S.apItems).where(eq(S.apItems.id, item.id)))[0].invValue);
    check("value is conserved: stock value is unchanged by the merge", Math.abs(after - before) < 0.01, `${before} -> ${after}`);
    check("and no journal entry was posted", (await journals()) === j0);

    // ── partial take: only part of each lot ──
    const c = await recv(500, 1, "2026-03-01", null), d = await recv(500, 3, "2026-03-02", "2027-06-01");
    lotIds.push(c, d);
    const p = await M.mergeLots(orgId, { date: "2026-12-21", sources: [{ lotId: c, qty: 200 }, { lotId: d, qty: 100 }] }, null);
    lotIds.push(p.lot.id);
    const pm = await lot(p.lot.id);
    check("a partial merge leaves the remainders in the sources", Number((await lot(c)).remainingQty) === 300 && Number((await lot(d)).remainingQty) === 400);
    check("and costs at the weighted average of what was taken: (200x1 + 100x3)/300", Math.abs(Number(pm.unitCost) - 500 / 300) < 1e-5, String(pm.unitCost));
    check("only one source has an expiry, so that is the merged expiry", String(pm.expiryDate).slice(0, 10) === "2027-06-01");
    check("an assigned lot number is created when none is typed", !!pm.lotNo);

    // ── refusals ──
    const one = await refused(M.mergeLots(orgId, { date: "2026-12-21", sources: [{ lotId: c, qty: 10 }] }, null));
    check("a single lot is refused", !!one && /at least two/i.test(one), one ?? "");
    const twice = await refused(M.mergeLots(orgId, { date: "2026-12-21", sources: [{ lotId: c, qty: 10 }, { lotId: c, qty: 10 }] }, null));
    check("the same lot twice is refused", !!twice && /twice/i.test(twice), twice ?? "");
    const tooMuch = await refused(M.mergeLots(orgId, { date: "2026-12-21", sources: [{ lotId: c, qty: 301 }, { lotId: d, qty: 10 }] }, null));
    check("more than a lot holds is refused", !!tooMuch && /only 300 is free/.test(tooMuch), tooMuch ?? "");
    const gone = await refused(M.mergeLots(orgId, { date: "2026-12-21", sources: [{ lotId: a, qty: 1 }, { lotId: d, qty: 10 }] }, null));
    check("an empty (depleted) lot is refused", !!gone && /empty|free/i.test(gone), gone ?? "");
    const dup = await refused(M.mergeLots(orgId, { date: "2026-12-21", lotNo: typedNo, sources: [{ lotId: c, qty: 10 }, { lotId: d, qty: 10 }] }, null));
    check("a lot number that already exists is refused", !!dup && /already exists/.test(dup), dup ?? "");
    const baddate = await refused(M.mergeLots(orgId, { date: "21/12/2026", sources: [{ lotId: c, qty: 10 }, { lotId: d, qty: 10 }] }, null));
    check("a non-ISO date is refused", !!baddate && /date/i.test(baddate), baddate ?? "");
    const junk = await refused(M.mergeLots(orgId, { date: "2026-12-21", sources: [{ lotId: "nope", qty: 1 }, { lotId: d, qty: 1 }] as any }, null));
    check("a malformed lot id is a validation error", !!junk && /not valid/i.test(junk), junk ?? "");
    check("a refused merge changed nothing", Number((await lot(c)).remainingQty) === 300 && Number((await lot(d)).remainingQty) === 400);

    // ── owners never mix ──
    const rc = await O.postClientReceipt(orgId, { partyId: customerId, receivedDate: "2026-12-21", lines: [
      { itemId: item.id, qty: 400, sourceLotNo: `K1-${stamp}` }, { itemId: item.id, qty: 300, sourceLotNo: `K2-${stamp}` }] }, null);
    receiptIds.push(rc.id); lotIds.push(...rc.lots.map(l => l.id));
    const mixed = await refused(M.mergeLots(orgId, { date: "2026-12-21", sources: [{ lotId: c, qty: 10 }, { lotId: rc.lots[0].id, qty: 10 }] }, null));
    check("our stock and a customer's cannot be merged", !!mixed && /different owners/i.test(mixed), mixed ?? "");
    const cm = await M.mergeLots(orgId, { date: "2026-12-21", sources: rc.lots.map(l => ({ lotId: l.id, qty: l.qty })) }, null);
    lotIds.push(cm.lot.id);
    const cml = await lot(cm.lot.id);
    check("a customer's lots merge into one customer lot at no cost", cml.ownerPartyId === customerId && Number(cml.unitCost) === 0 && Number(cml.remainingQty) === 700);
    check("the customer's own lot numbers differ, so none is carried forward", cml.sourceLotNo === null);

    // ── quantity held by machine loads cannot be merged away ──
    const [wc] = await db.insert(S.workCentres).values({ orgId, name: `E2E Merge Winch ${stamp}`, maxLoad: "500" } as any).returning();
    wcIds.push(wc.id);
    const e = await recv(400, 1, "2026-04-01", null), f = await recv(400, 1, "2026-04-02", null);
    lotIds.push(e, f);
    await B.createLoads(orgId, { lotIds: [e], loads: [{ workCentreId: wc.id, qty: 300 }] }, null);
    const held = await refused(M.mergeLots(orgId, { date: "2026-12-21", sources: [{ lotId: e, qty: 200 }, { lotId: f, qty: 10 }] }, null));
    check("quantity planned in a machine load cannot be merged away", !!held && /only 100 is free/.test(held), held ?? "");
    const heldOk = await M.mergeLots(orgId, { date: "2026-12-21", sources: [{ lotId: e, qty: 100 }, { lotId: f, qty: 10 }] }, null);
    lotIds.push(heldOk.lot.id);
    check("the free part can be merged", heldOk.lot.qty === 110);

    // ── two merges at once of the same lots ──
    const g = await recv(100, 1, "2026-05-01", null), h = await recv(100, 1, "2026-05-02", null);
    lotIds.push(g, h);
    const race = await Promise.allSettled([
      M.mergeLots(orgId, { date: "2026-12-21", sources: [{ lotId: g, qty: 100 }, { lotId: h, qty: 100 }] }, null),
      M.mergeLots(orgId, { date: "2026-12-21", sources: [{ lotId: g, qty: 100 }, { lotId: h, qty: 100 }] }, null),
    ]);
    for (const x of race) if (x.status === "fulfilled") lotIds.push(x.value.lot.id);
    const gl = await lot(g), hl = await lot(h);
    check("two simultaneous merges never draw a lot below zero", Number(gl.remainingQty) >= 0 && Number(hl.remainingQty) >= 0, `${gl.remainingQty}/${hl.remainingQty}`);
    check("at most one of them succeeds", race.filter(x => x.status === "fulfilled").length <= 1, race.map(x => x.status).join(","));
    check("and if one failed, nothing is left half-merged", race.some(x => x.status === "fulfilled") ? Number(gl.remainingQty) === 0 && Number(hl.remainingQty) === 0 : Number(gl.remainingQty) === 100 && Number(hl.remainingQty) === 100);
    check("no journal entry at any point", (await journals()) === j0);
  } finally {
    const batches = wcIds.length ? await db.select({ id: S.processBatches.id }).from(S.processBatches).where(and(eq(S.processBatches.orgId, orgId), inArray(S.processBatches.workCentreId, wcIds))) : [];
    if (batches.length) await db.delete(S.processBatches).where(inArray(S.processBatches.id, batches.map(b => b.id)));
    if (lotIds.length) {
      await db.delete(S.lotRelots).where(and(eq(S.lotRelots.orgId, orgId), or(inArray(S.lotRelots.fromLotId, lotIds), inArray(S.lotRelots.toLotId, lotIds))));
      await db.delete(S.inventoryMovements).where(and(eq(S.inventoryMovements.orgId, orgId), inArray(S.inventoryMovements.lotId, lotIds)));
      await db.delete(S.inventoryLots).where(and(eq(S.inventoryLots.orgId, orgId), inArray(S.inventoryLots.id, lotIds)));
    }
    if (receiptIds.length) await db.delete(S.clientReceipts).where(inArray(S.clientReceipts.id, receiptIds));
    if (wcIds.length) await db.delete(S.workCentres).where(inArray(S.workCentres.id, wcIds));
    await V.recalcItemCache(orgId, item.id);
    console.log("cleaned up");
  }
  console.log(failed ? `\n${failed} CHECK(S) FAILED` : "\nALL CHECKS PASSED");
  process.exit(failed ? 1 : 0);
}

main().catch(e => { console.error(e); process.exit(1); });
