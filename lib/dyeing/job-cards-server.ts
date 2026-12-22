/**
 * Job cards, database half. A card is words and a date on a customer's lot: nothing here moves stock or posts.
 */

import { db } from "@/db";
import { and, asc, eq, gt, inArray, isNotNull, sql } from "drizzle-orm";
import { apItems, inventoryLots, lotJobCards, parties, processBatchLots } from "@/db/schema";
import { LedgerValidationError } from "@/lib/ledger";
import { isBlankCard, jobCardError, mergeJobCards, readJobCard, summariseCards, type JobCard, type JobCardInput } from "@/lib/dyeing/job-card";

const fail = (m: string): never => { throw new LedgerValidationError(m); };
const isUuid = (v: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);

export async function cardsByLot(orgId: string, lotIds: string[]): Promise<Map<string, JobCard>> {
  if (!lotIds.length) return new Map();
  const rows = await db.select().from(lotJobCards).where(and(eq(lotJobCards.orgId, orgId), inArray(lotJobCards.lotId, lotIds)));
  return new Map(rows.map(r => [r.lotId, { shade: r.shade, wash: r.wash, promisedDate: r.promisedDate, note: r.note }]));
}

/** Write cards for lots this organisation has just created. Blank cards are skipped. */
export async function insertCards(orgId: string, cards: { lotId: string; card: JobCard | null }[], actorId: string | null) {
  const rows = cards.flatMap(c => (c.card && !isBlankCard(c.card) ? [{ orgId, lotId: c.lotId, ...c.card, updatedBy: actorId }] : []));
  if (rows.length) await db.insert(lotJobCards).values(rows);
}

/** A lot made from others keeps what was asked for on them (see mergeJobCards). */
export async function carryCards(orgId: string, fromLotIds: string[], toLotIds: string[], actorId: string | null) {
  const found = await cardsByLot(orgId, fromLotIds);
  if (!found.size) return;
  const card = mergeJobCards(fromLotIds.map(id => found.get(id) ?? null));
  await insertCards(orgId, toLotIds.map(lotId => ({ lotId, card })), actorId);
}

/** Shade and earliest promise for each batch, from the job cards of the lots it draws from. */
export async function cardsByBatch(orgId: string, batchIds: string[]) {
  const out = new Map<string, { shade: string | null; promisedDate: string | null }>();
  if (!batchIds.length) return out;
  const rows = await db.select({
    batchId: processBatchLots.batchId, shade: lotJobCards.shade, wash: lotJobCards.wash, promisedDate: lotJobCards.promisedDate, note: lotJobCards.note,
  }).from(processBatchLots)
    .innerJoin(lotJobCards, eq(lotJobCards.lotId, processBatchLots.lotId))
    .where(and(eq(processBatchLots.orgId, orgId), inArray(processBatchLots.batchId, batchIds)));
  const by = new Map<string, JobCard[]>();
  for (const r of rows) by.set(r.batchId, [...(by.get(r.batchId) ?? []), r]);
  for (const [id, cards] of by) out.set(id, summariseCards(cards));
  return out;
}

/** Promises on goods that are still with us (the lot has quantity left). */
export async function openPromises(orgId: string) {
  return db.select({
    lotId: inventoryLots.id, lotNo: inventoryLots.lotNo, sourceLotNo: inventoryLots.sourceLotNo, customer: parties.name,
    item: apItems.name, uom: apItems.baseUom, remaining: inventoryLots.remainingQty, shade: lotJobCards.shade, promisedDate: lotJobCards.promisedDate,
  }).from(lotJobCards)
    .innerJoin(inventoryLots, eq(inventoryLots.id, lotJobCards.lotId))
    .innerJoin(apItems, eq(apItems.id, inventoryLots.itemId))
    .innerJoin(parties, eq(parties.id, inventoryLots.ownerPartyId))
    .where(and(eq(lotJobCards.orgId, orgId), isNotNull(lotJobCards.promisedDate), gt(inventoryLots.remainingQty, "0")))
    .orderBy(asc(lotJobCards.promisedDate));
}

async function customerLot(orgId: string, lotId: string) {
  if (!isUuid(lotId)) fail("Lot not found.");
  const [lot] = await db.select({
    id: inventoryLots.id, lotNo: inventoryLots.lotNo, sourceLotNo: inventoryLots.sourceLotNo, receivedDate: inventoryLots.receivedDate,
    received: inventoryLots.origQty, remaining: inventoryLots.remainingQty, packageCount: inventoryLots.packageCount,
    descriptor: inventoryLots.descriptor, ownerPartyId: inventoryLots.ownerPartyId, ownerName: parties.name,
    itemName: apItems.name, uom: apItems.baseUom,
  }).from(inventoryLots)
    .innerJoin(apItems, eq(apItems.id, inventoryLots.itemId))
    .innerJoin(parties, eq(parties.id, inventoryLots.ownerPartyId))
    .where(and(eq(inventoryLots.orgId, orgId), eq(inventoryLots.id, lotId), sql`${inventoryLots.ownerPartyId} is not null`)).limit(1);
  if (!lot) fail("That lot of a customer's goods was not found.");
  return lot!;
}

/** Everything the printed card shows. */
export async function jobCardFor(orgId: string, lotId: string) {
  const lot = await customerLot(orgId, lotId);
  const card = (await cardsByLot(orgId, [lot.id])).get(lot.id) ?? { shade: null, wash: null, promisedDate: null, note: null };
  return { ...lot, received: Number(lot.received), remaining: Number(lot.remaining), card };
}

export async function setJobCard(orgId: string, lotId: string, input: JobCardInput, actorId: string | null) {
  const lot = await customerLot(orgId, lotId);
  const card = readJobCard(input);
  const why = jobCardError(card, lot.receivedDate);
  if (why) fail(why);
  if (isBlankCard(card)) {
    await db.delete(lotJobCards).where(and(eq(lotJobCards.orgId, orgId), eq(lotJobCards.lotId, lot.id)));
  } else {
    await db.insert(lotJobCards).values({ orgId, lotId: lot.id, ...card, updatedBy: actorId })
      .onConflictDoUpdate({ target: lotJobCards.lotId, set: { ...card, updatedBy: actorId, updatedAt: new Date() } });
  }
  return { lotId: lot.id, card };
}
