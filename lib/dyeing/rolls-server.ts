/**
 * Roll lists, database half. A roll list is a breakdown of a lot's quantity: nothing here moves stock or posts.
 *
 * A roll is FREE while it is in no batch, or only in a cancelled one. The free rolls of a lot add up to what is
 * free in the lot (within ROLL_TOLERANCE); planning claims rolls with one conditional update.
 */

import { db } from "@/db";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { inventoryLots, lotRolls, processBatches } from "@/db/schema";
import { LedgerValidationError } from "@/lib/ledger";
import { allocatedByLot } from "@/lib/inventory/valuation";
import { roundQty } from "@/lib/inventory/round";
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
  return { lotId: lot.id, lotNo: lot.lotNo, free: freeQty, rolls: (await rollsByLot(orgId, [lot.id])).get(lot.id) ?? [] };
}

/**
 * Replace the lot's FREE rolls with this list. Rolls already in a batch stay as they are. An empty list removes
 * the free rolls, which puts the lot back to planning by quantity.
 */
export async function setLotRolls(orgId: string, lotId: string, text: string) {
  const { lot, free: freeQty } = await customerLot(orgId, lotId);
  const { rolls, error } = parseRolls(text);
  if (error) fail(error);
  if (rolls.length && Math.abs(rollTotal(rolls) - freeQty) > ROLL_TOLERANCE) {
    fail(`These ${rolls.length} rolls add up to ${rollTotal(rolls)}, but ${freeQty} is free in this lot. The list must match.`);
  }
  const all = (await rollsByLot(orgId, [lot.id])).get(lot.id) ?? [];
  const startAt = all.filter(r => !r.free).reduce((n, r) => Math.max(n, r.rollNo), 0) + 1;
  await db.delete(lotRolls).where(and(eq(lotRolls.orgId, orgId), eq(lotRolls.lotId, lot.id), free));
  await insertRolls(orgId, lot.id, rolls, startAt);
  return lotRollState(orgId, lot.id);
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
