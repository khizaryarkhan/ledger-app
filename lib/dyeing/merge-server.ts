/**
 * Merging lots — the database half (rules are pure, in merge.ts). Many lots become ONE new lot.
 *
 * Like a re-lot it moves quantity between lots and posts NO journal entry: value leaves the sources at their
 * own unit costs and arrives in the new lot at the weighted average, so the books do not move. neon-http has
 * no transactions: everything is validated before the first write, each source's quantity is CLAIMED in one
 * atomic statement that cannot go below what is allocated, and a failure part-way gives every claim back and
 * removes what this call created.
 */

import { db } from "@/db";
import { and, eq, inArray, sql } from "drizzle-orm";
import { apItems, inventoryLots, inventoryMovements, lotRelots } from "@/db/schema";
import { LedgerValidationError } from "@/lib/ledger";
import { nextDocNumber } from "@/lib/accounting/numbering";
import { kindOf } from "@/lib/inventory/item-kinds";
import { allocatedByLot, commitReceipt, recalcItemCache, reachableSlices } from "@/lib/inventory/valuation";
import { assertOneOrderLine } from "@/lib/dyeing/order-links";
import { assertNotInDyeLot } from "@/lib/dyeing/dye-lot-links";
import { ensureDefaultLocation, placementsForLots, placeQty, takeQty } from "@/lib/inventory/locations";
import { QTY_EPSILON, roundQty } from "@/lib/inventory/round";
import { mergeError, mergeResult, type MergeLot } from "@/lib/dyeing/merge";
import { carryCards } from "@/lib/dyeing/job-cards-server";
import { carryReceiving } from "@/lib/dyeing/lot-receiving-server";
import { assertNoFreeRolls } from "@/lib/dyeing/rolls-server";

const num = (v: unknown) => Number(v ?? 0);
const nQty = (n: number) => (Math.round((Number(n) || 0) * 1e6) / 1e6).toFixed(6);
const n6 = nQty;
const n4 = (n: number) => (Math.round((Number(n) || 0) * 1e4) / 1e4).toFixed(4);
const fail = (m: string): never => { throw new LedgerValidationError(m); };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_SOURCES = 50;

export type MergeCommand = {
  date?: string | null;
  lotNo?: string | null;
  reason?: string | null;
  sources?: { lotId?: string | null; qty?: number | string | null }[] | null;
};

/** Merge several lots of one item and one owner into one new lot at the weighted-average cost and the earliest expiry. */
export async function mergeLots(orgId: string, input: MergeCommand, actorId: string | null) {
  const raw = input.sources;
  if (!Array.isArray(raw) || !raw.length) fail("Choose the lots to merge and how much to take from each.");
  if (raw!.length > MAX_SOURCES) fail(`Merge at most ${MAX_SOURCES} lots at a time.`);
  const wanted = raw!.map(s => {
    const id = String(s?.lotId ?? "");
    const qty = Number(s?.qty);
    if (!UUID.test(id)) fail("One of the lots is not valid.");
    if (!Number.isFinite(qty)) fail("Enter a quantity for every lot.");
    return { id, qty };
  });
  const ids = wanted.map(w => w.id);

  const rows = await db.select().from(inventoryLots).where(and(eq(inventoryLots.orgId, orgId), inArray(inventoryLots.id, ids)));
  const byId = new Map(rows.map(r => [r.id, r]));
  if (ids.some(id => !byId.has(id))) fail("One of the lots was not found.");
  await assertNotInDyeLot(orgId, ids, "Remove them from the dye lot before merging them.");
  await assertNoFreeRolls(orgId, ids);
  await assertOneOrderLine(orgId, ids);
  const held = await allocatedByLot(orgId, [...new Set(ids)], null);

  const lots: MergeLot[] = wanted.map(w => {
    const r = byId.get(w.id)!;
    return {
      lotId: r.id, itemId: r.itemId, remaining: num(r.remainingQty), allocated: held.get(r.id) ?? 0, unitCost: num(r.unitCost),
      ownerPartyId: r.ownerPartyId, status: r.status, receivedDate: r.receivedDate as any, expiryDate: r.expiryDate as any,
      bestBeforeDate: r.bestBeforeDate as any, productionDate: r.productionDate as any, supplierId: r.supplierId,
      supplierSkuId: r.supplierSkuId, skuId: r.skuId, supplierBatchNo: r.supplierBatchNo, sourceLotNo: r.sourceLotNo,
      descriptor: r.descriptor, altUom: r.altUom, take: w.qty,
    };
  });
  const why = mergeError(lots, { date: input.date, lotNo: input.lotNo });
  if (why) fail(why);

  const [item] = await db.select().from(apItems).where(and(eq(apItems.id, lots[0].itemId), eq(apItems.orgId, orgId))).limit(1);
  if (!item) fail("The item was not found.");
  if (!kindOf(item!.productType).tracked) fail(`${item!.name} is not a stocked item.`);

  const typed = input.lotNo?.trim() || null;
  if (typed) {
    const [taken] = await db.select({ no: inventoryLots.lotNo }).from(inventoryLots)
      .where(and(eq(inventoryLots.orgId, orgId), eq(inventoryLots.lotNo, typed))).limit(1);
    if (taken) fail(`Lot number ${typed} already exists. Choose another, or leave it blank to have one assigned.`);
  }

  // Where each source's stock physically is. Quarantined or unlocated stock cannot be merged: the new lot would
  // be placed somewhere it never was and the sources' placements would no longer add up.
  const placements = await placementsForLots(orgId, ids);
  const takesBySource = lots.map(l => {
    const slices = reachableSlices(placements.get(l.lotId) ?? [], roundQty(l.remaining - (l.allocated ?? 0)), null);
    const reachable = roundQty(slices.reduce((s, x) => s + x.qty, 0));
    if (reachable + QTY_EPSILON < l.take) {
      fail(`Only ${reachable} of lot ${byId.get(l.lotId)!.lotNo ?? ""} can be merged: the rest is in quarantine or has no recorded location. Move or release it first.`);
    }
    let need = roundQty(l.take);
    const takes: { locationId: string | null; qty: number }[] = [];
    for (const s of slices) {
      if (need <= QTY_EPSILON) break;
      const q = Math.min(s.qty, need);
      if (q > QTY_EPSILON) { takes.push({ locationId: s.locationId, qty: roundQty(q) }); need = roundQty(need - q); }
    }
    return takes;
  });

  const merged = mergeResult(lots);
  const relotId = crypto.randomUUID();
  const relotNo = await nextDocNumber(orgId, "Relot");

  // Claim every source FIRST, each in one atomic statement that cannot go below what is allocated, so two
  // merges (or a merge and a re-lot) of the same lot can never both succeed.
  const claimed: { lotId: string; qty: number }[] = [];
  const giveBack = async () => {
    for (const c of claimed) {
      await db.update(inventoryLots).set({
        remainingQty: sql`${inventoryLots.remainingQty} + ${nQty(c.qty)}`, status: "Open",
      }).where(and(eq(inventoryLots.id, c.lotId), eq(inventoryLots.orgId, orgId)));
    }
  };
  for (const l of lots) {
    const got = await db.update(inventoryLots).set({
      remainingQty: sql`${inventoryLots.remainingQty} - ${nQty(l.take)}`,
      status: sql`case when ${inventoryLots.remainingQty} - ${nQty(l.take)} <= 0 then 'Depleted' else 'Open' end`,
    }).where(and(eq(inventoryLots.id, l.lotId), eq(inventoryLots.orgId, orgId),
      sql`${inventoryLots.remainingQty} - ${nQty(l.take)} >= ${nQty(l.allocated ?? 0)}`)).returning({ id: inventoryLots.id });
    if (!got.length) {
      await giveBack();
      fail("A lot changed while you were merging. Reload and try again; nothing was moved.");
    }
    claimed.push({ lotId: l.lotId, qty: l.take });
  }

  const fallbackLoc = await ensureDefaultLocation(orgId);
  const firstLoc = takesBySource.flat()[0]?.locationId ?? fallbackLoc;
  let newLotId: string;
  try {
    newLotId = await commitReceipt(orgId, {
      itemId: item!.id, qty: merged.qty, unitCost: merged.unitCost, productType: item!.productType, sourceType: "relot",
      lotNo: typed, skuId: merged.skuId, supplierId: merged.supplierId, supplierSkuId: merged.supplierSkuId,
      expiryDate: merged.expiryDate, supplierBatchNo: merged.supplierBatchNo, productionDate: merged.productionDate,
      bestBeforeDate: merged.bestBeforeDate, ownerPartyId: lots[0].ownerPartyId ?? null, sourceLotNo: merged.sourceLotNo,
      descriptor: merged.descriptor, altUom: merged.altUom,
      receivedDate: input.date!, refType: "Relot", refId: relotId, entryId: null, createdBy: actorId,
      note: `Merged from ${lots.length} lots${input.reason ? ` · ${input.reason}` : ""}`, locationId: firstLoc,
    });
    // commitReceipt put all of it at the first place; move the share that really came from other places.
    const perLoc = new Map<string, number>();
    for (const t of takesBySource.flat()) if (t.locationId) perLoc.set(t.locationId, roundQty((perLoc.get(t.locationId) ?? 0) + t.qty));
    for (const [loc, q] of perLoc) {
      if (loc !== firstLoc) { await takeQty(orgId, newLotId, firstLoc, q); await placeQty(orgId, newLotId, loc, q); }
    }
    await carryCards(orgId, lots.map(l => l.lotId), [newLotId], actorId);
    await carryReceiving(orgId, lots.map(l => l.lotId), [newLotId]);
    // The merged lot keeps the age of its oldest part, so FIFO order is not disturbed by merging.
    if (merged.receivedDate) await db.update(inventoryLots).set({ receivedDate: merged.receivedDate }).where(and(eq(inventoryLots.orgId, orgId), eq(inventoryLots.id, newLotId)));
  } catch (e) {
    console.error(`[merge] ${relotNo} failed after claiming the sources; removing the new lot and giving the quantity back`, e);
    await db.delete(inventoryMovements).where(and(eq(inventoryMovements.orgId, orgId), eq(inventoryMovements.refId, relotId)));
    await db.delete(inventoryLots).where(and(eq(inventoryLots.orgId, orgId), eq(inventoryLots.sourceId, relotId)));
    await giveBack();
    await recalcItemCache(orgId, item!.id);
    throw e;
  }

  // The quantity is already claimed. Record the rest in as few statements as possible.
  try {
    for (let i = 0; i < lots.length; i++) for (const tk of takesBySource[i]) if (tk.locationId) await takeQty(orgId, lots[i].lotId, tk.locationId, tk.qty);
    const outs = lots.flatMap((l, i) => takesBySource[i].map(tk => ({
      orgId, itemId: item!.id, skuId: byId.get(l.lotId)!.skuId, lotId: l.lotId, movementType: "relot_out",
      qty: nQty(-tk.qty), unitCost: n6(l.unitCost), totalCost: n4(-(tk.qty * l.unitCost)), fromLocationId: tk.locationId,
      refType: "Relot", refId: relotId, entryId: null, movementDate: input.date!,
      note: `Merged into a new lot${input.reason ? ` · ${input.reason}` : ""}`, createdBy: actorId,
    })));
    if (outs.length) await db.insert(inventoryMovements).values(outs as any);
    await db.insert(lotRelots).values(lots.map(l => ({
      orgId, relotId, relotNo, fromLotId: l.lotId, toLotId: newLotId, qty: nQty(l.take),
      relotDate: input.date!, reason: input.reason?.trim().slice(0, 64) || "merge", createdBy: actorId,
    })) as any);
  } catch (e) {
    console.error(`[merge] ${relotNo} CLAIMED the source lots but could not finish recording it; check lots ${lots.map(l => byId.get(l.lotId)!.lotNo).join(", ")}`, e);
    throw e;
  }
  await recalcItemCache(orgId, item!.id);

  const [made] = await db.select({ id: inventoryLots.id, lotNo: inventoryLots.lotNo, qty: inventoryLots.origQty, unitCost: inventoryLots.unitCost, expiryDate: inventoryLots.expiryDate })
    .from(inventoryLots).where(eq(inventoryLots.id, newLotId));
  return {
    relotId, relotNo, mergedFrom: lots.map(l => byId.get(l.lotId)!.lotNo),
    lot: { id: made.id, lotNo: made.lotNo, qty: num(made.qty), unitCost: num(made.unitCost), expiryDate: made.expiryDate as any },
  };
}
