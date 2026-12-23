/**
 * Roll lists, database half. A roll list is a breakdown of a lot's quantity: nothing here moves stock or posts.
 *
 * A roll is FREE while it is in no batch, or only in a cancelled one. The free rolls of a lot add up to what is
 * free in the lot (within ROLL_TOLERANCE); planning claims rolls with one conditional update.
 */

import { db } from "@/db";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { inventoryLots, inventoryMovements, lotReceiving, lotRolls, lotWeightCorrections, processBatches } from "@/db/schema";
import { LedgerValidationError } from "@/lib/ledger";
import { allocatedByLot } from "@/lib/inventory/valuation";
import { assertNotInDyeLot } from "@/lib/dyeing/dye-lot-links";
import { ensureDefaultLocation, placementsForLots, placeQty, takeQty } from "@/lib/inventory/locations";
import { QTY_EPSILON, roundQty } from "@/lib/inventory/round";
import { ROLL_TOLERANCE, parseRolls, rollTotal, type RollInput } from "@/lib/dyeing/rolls";

const fail = (m: string): never => { throw new LedgerValidationError(m); };
const isUuid = (v: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const free = sql`(${lotRolls.batchId} is null or exists (select 1 from process_batches pb where pb.id = ${lotRolls.batchId} and pb.status = 'Cancelled'))`;

export type LotRoll = { id: string; lotId: string; rollNo: number; tag: string | null; weight: number; batchNo: string | null; free: boolean };

export async function rollsByLot(orgId: string, lotIds: string[]): Promise<Map<string, LotRoll[]>> {
  const out = new Map<string, LotRoll[]>();
  if (!lotIds.length) return out;
  const rows = await db.select({
    id: lotRolls.id, lotId: lotRolls.lotId, rollNo: lotRolls.rollNo, tag: lotRolls.tag, weight: lotRolls.weight,
    batchNo: processBatches.batchNo, status: processBatches.status,
  }).from(lotRolls).leftJoin(processBatches, eq(processBatches.id, lotRolls.batchId))
    .where(and(eq(lotRolls.orgId, orgId), inArray(lotRolls.lotId, lotIds))).orderBy(asc(lotRolls.rollNo));
  for (const r of rows) {
    const isFree = r.status == null || r.status === "Cancelled";
    out.set(r.lotId, [...(out.get(r.lotId) ?? []), { id: r.id, lotId: r.lotId, rollNo: r.rollNo, tag: r.tag, weight: Number(r.weight), batchNo: isFree ? null : r.batchNo, free: isFree }]);
  }
  return out;
}

export async function insertRolls(orgId: string, lotId: string, rolls: RollInput[], startAt = 1) {
  if (rolls.length) await db.insert(lotRolls).values(rolls.map((r, i) => ({ orgId, lotId, rollNo: startAt + i, tag: r.tag, weight: r.weight.toFixed(6) })));
}

/** Refuse to move quantity out of a lot whose rolls would be left behind. */
export async function assertNoFreeRolls(orgId: string, lotIds: string[]) {
  const [row] = lotIds.length ? await db.select({ lotNo: inventoryLots.lotNo }).from(lotRolls)
    .innerJoin(inventoryLots, eq(inventoryLots.id, lotRolls.lotId))
    .where(and(eq(lotRolls.orgId, orgId), inArray(lotRolls.lotId, lotIds), free)).limit(1) : [];
  if (row) fail(`Lot ${row.lotNo ?? ""} is listed roll by roll. Remove its roll list first, then list the rolls of the new lot.`);
}

async function customerLot(orgId: string, lotId: string) {
  if (!isUuid(lotId)) fail("Lot not found.");
  const [lot] = await db.select().from(inventoryLots)
    .where(and(eq(inventoryLots.orgId, orgId), eq(inventoryLots.id, lotId), sql`${inventoryLots.ownerPartyId} is not null`)).limit(1);
  if (!lot) fail("That lot of a customer's goods was not found.");
  const held = (await allocatedByLot(orgId, [lot!.id], null)).get(lot!.id) ?? 0;
  return { lot: lot!, free: roundQty(Number(lot!.remainingQty) - held) };
}

export async function lotRollState(orgId: string, lotId: string) {
  const { lot, free: freeQty } = await customerLot(orgId, lotId);
  const [received] = await db.select().from(lotReceiving).where(and(eq(lotReceiving.orgId, orgId), eq(lotReceiving.lotId, lot.id))).limit(1);
  const corrections = await db.select().from(lotWeightCorrections)
    .where(and(eq(lotWeightCorrections.orgId, orgId), eq(lotWeightCorrections.lotId, lot.id))).orderBy(asc(lotWeightCorrections.createdAt));
  return {
    lotId: lot.id, lotNo: lot.lotNo, free: freeQty, rolls: (await rollsByLot(orgId, [lot.id])).get(lot.id) ?? [],
    gate: received?.rollsGate != null ? { rolls: received.rollsGate, weight: Number(received.weightGate), reasonGiven: !!received.diffReason } : null,
    corrections: corrections.map(c => ({ oldWeight: Number(c.oldWeight), newWeight: Number(c.newWeight), reason: c.reason, at: c.createdAt })),
  };
}

/**
 * Replace the lot's FREE rolls with this list. Rolls already in a batch stay as they are. An empty list removes
 * the free rolls, which puts the lot back to planning by quantity.
 */
export async function setLotRolls(orgId: string, lotId: string, text: string, opts: { reason?: string | null; actorId?: string | null } = {}) {
  const { lot, free: freeQty } = await customerLot(orgId, lotId);
  const { rolls, error } = parseRolls(text);
  if (error) fail(error);
  await assertNotInDyeLot(orgId, [lot.id], "Remove them from the dye lot before changing the roll list.");
  const reason = String(opts.reason ?? "").trim().slice(0, 255);
  const total = rollTotal(rolls);
  const mismatch = rolls.length > 0 && Math.abs(total - freeQty) > ROLL_TOLERANCE;
  if (mismatch && !reason) {
    fail(`These ${rolls.length} rolls add up to ${total}, but ${freeQty} is free in this lot. The list must match, or give a reason to correct the received weight.`);
  }
  const all = (await rollsByLot(orgId, [lot.id])).get(lot.id) ?? [];
  const received = Number(lot.origQty);
  // "The whole lot": as received, nothing used, converted, delivered or in a batch.
  const untouched = Math.abs(Number(lot.remainingQty) - received) <= QTY_EPSILON && Math.abs(freeQty - received) <= QTY_EPSILON && all.every(r => r.free);
  const [gate] = await db.select().from(lotReceiving).where(and(eq(lotReceiving.orgId, orgId), eq(lotReceiving.lotId, lot.id))).limit(1);
  const countDiffers = untouched && rolls.length > 0 && gate?.rollsGate != null && gate.rollsGate !== rolls.length;
  if (countDiffers && !gate!.diffReason && !reason) fail(`The gate pass said ${gate!.rollsGate} rolls and you listed ${rolls.length}. Give a reason.`);
  if (mismatch) await correctWeight(orgId, lot, total, reason, untouched, opts.actorId ?? null);
  const startAt = all.filter(r => !r.free).reduce((n, r) => Math.max(n, r.rollNo), 0) + 1;
  await db.delete(lotRolls).where(and(eq(lotRolls.orgId, orgId), eq(lotRolls.lotId, lot.id), free));
  await insertRolls(orgId, lot.id, rolls, startAt);
  if (untouched && rolls.length) {
    if (gate) {
      await db.update(lotReceiving).set({
        method: "rolls", rollsReceived: rolls.length,
        ...(reason && !gate.diffReason ? { diffReason: "other", diffNote: reason } : {}),
      }).where(and(eq(lotReceiving.orgId, orgId), eq(lotReceiving.lotId, lot.id)));
      await db.update(inventoryLots).set({ packageCount: rolls.length }).where(and(eq(inventoryLots.orgId, orgId), eq(inventoryLots.id, lot.id)));
    }
  }
  return lotRollState(orgId, lot.id);
}

/**
 * Correct what was received, keeping the old figure. Only for a lot still exactly as received: the receipt's own
 * quantity is restated (lot, movement and place together), so a void and the stock statement stay consistent.
 */
async function correctWeight(orgId: string, lot: typeof inventoryLots.$inferSelect, next: number, reason: string, untouched: boolean, actorId: string | null) {
  if (lot.sourceType !== "customer" || !untouched) {
    fail("The received weight can only be corrected while the lot is exactly as received: not batched, converted or delivered.");
  }
  const old = Number(lot.origQty);
  const claimed = await db.update(inventoryLots).set({ origQty: next.toFixed(6), remainingQty: next.toFixed(6) })
    .where(and(eq(inventoryLots.orgId, orgId), eq(inventoryLots.id, lot.id),
      sql`${inventoryLots.remainingQty} = ${old.toFixed(6)} and ${inventoryLots.origQty} = ${old.toFixed(6)}`)).returning({ id: inventoryLots.id });
  if (!claimed.length) fail("That lot changed while you were correcting it. Reload and try again.");
  const moved: { locationId: string; qty: number }[] = [];   // what this call put into (+) or took from (-) each place
  try {
    // The old figure is written first: it must never be lost once the lot says otherwise.
    await db.insert(lotWeightCorrections).values({ orgId, lotId: lot.id, oldWeight: old.toFixed(6), newWeight: next.toFixed(6), reason, createdBy: actorId });
    let delta = roundQty(next - old);
    const placements = (await placementsForLots(orgId, [lot.id])).get(lot.id) ?? [];
    if (delta > 0) {
      const at = placements[0]?.locationId ?? await ensureDefaultLocation(orgId);
      await placeQty(orgId, lot.id, at, delta);
      moved.push({ locationId: at, qty: delta });
    }
    for (const p of placements) {
      if (delta >= -QTY_EPSILON) break;
      const took = await takeQty(orgId, lot.id, p.locationId, Math.min(-delta, Number(p.qty)));
      moved.push({ locationId: p.locationId, qty: -took });
      delta = roundQty(delta + took);
    }
    await db.update(inventoryMovements).set({ qty: next.toFixed(6) }).where(and(eq(inventoryMovements.orgId, orgId),
      eq(inventoryMovements.lotId, lot.id), eq(inventoryMovements.movementType, "receipt")));
    await db.update(lotReceiving).set({ weightReceived: next.toFixed(6) }).where(and(eq(lotReceiving.orgId, orgId), eq(lotReceiving.lotId, lot.id)));
  } catch (e) {
    // Put back exactly what this call changed: there are no transactions to do it for us.
    console.error(`[rolls] weight correction of lot ${lot.lotNo} from ${old} to ${next} failed; restoring`, e);
    try {
      for (const m of moved) {
        if (m.qty > 0) await takeQty(orgId, lot.id, m.locationId, m.qty);
        else await placeQty(orgId, lot.id, m.locationId, -m.qty);
      }
      await db.update(inventoryLots).set({ origQty: old.toFixed(6), remainingQty: old.toFixed(6) }).where(and(eq(inventoryLots.orgId, orgId), eq(inventoryLots.id, lot.id)));
      await db.update(inventoryMovements).set({ qty: old.toFixed(6) }).where(and(eq(inventoryMovements.orgId, orgId),
        eq(inventoryMovements.lotId, lot.id), eq(inventoryMovements.movementType, "receipt")));
      await db.update(lotReceiving).set({ weightReceived: old.toFixed(6) }).where(and(eq(lotReceiving.orgId, orgId), eq(lotReceiving.lotId, lot.id)));
      await db.delete(lotWeightCorrections).where(and(eq(lotWeightCorrections.orgId, orgId), eq(lotWeightCorrections.lotId, lot.id),
        eq(lotWeightCorrections.newWeight, next.toFixed(6)), eq(lotWeightCorrections.oldWeight, old.toFixed(6))));
    } catch (undo) {
      console.error(`[rolls] lot ${lot.lotNo} could not be restored; check its quantity`, undo);
    }
    throw e;
  }
}

/** The free rolls of these lots, in lot then roll order. */
export async function freeRollsOf(orgId: string, lotIds: string[]) {
  const by = await rollsByLot(orgId, lotIds);
  return lotIds.flatMap(id => (by.get(id) ?? []).filter(r => r.free));
}

export async function rollCountByBatch(orgId: string, batchIds: string[]): Promise<Map<string, number>> {
  if (!batchIds.length) return new Map();
  const rows = await db.select({ batchId: lotRolls.batchId, n: sql<number>`count(*)::int` }).from(lotRolls)
    .where(and(eq(lotRolls.orgId, orgId), inArray(lotRolls.batchId, batchIds))).groupBy(lotRolls.batchId);
  return new Map(rows.map(r => [r.batchId!, Number(r.n)]));
}

/** Put rolls in a batch. False when any of them was taken meanwhile. */
export async function claimRolls(orgId: string, batchId: string, rollIds: string[]) {
  const got = await db.update(lotRolls).set({ batchId })
    .where(and(eq(lotRolls.orgId, orgId), inArray(lotRolls.id, rollIds), free)).returning({ id: lotRolls.id });
  return got.length === rollIds.length;
}
