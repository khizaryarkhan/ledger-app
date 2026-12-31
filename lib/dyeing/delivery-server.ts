/**
 * Customer deliveries: the db half of lib/dyeing/delivery.ts. Goods a customer owns are handed back after processing.
 *
 * Quantity and lot number ONLY. Nothing here posts a journal entry, a cost or a stock value, and nothing touches Shipping:
 * a delivery frees quantity on the customer's lot (what went out plus the lot's share of process loss) and the placement it
 * was taken from, records a movement of zero cost, and is voidable until it has been invoiced.
 *
 * neon-http has no transactions: everything is validated before the first write; each lot is then claimed in one atomic
 * statement; and a failure part-way puts back exactly what this call took and removes what it created.
 */

import { db } from "@/db";
import { letterhead } from "@/lib/dyeing/letterhead";
import { waitingForReport } from "@/lib/dyeing/testing-server";
import { shareInfo, type ShareInfo } from "@/lib/dyeing/challan-server";
import { greyPart, type ChallanLine } from "@/lib/dyeing/challan";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import {
  apItems, clientReceipts, customerDeliveries, customerDeliveryLines, inventoryLots, reworkLines, inventoryMovements, loadChecks, parties,
  processBatchLots, processBatches, transactionLinks,
} from "@/db/schema";
import { LedgerValidationError } from "@/lib/ledger";
import { nextDocNumber } from "@/lib/accounting/numbering";
import { placeQty, placementsForLots, takeQty } from "@/lib/inventory/locations";
import { roundQty, QTY_EPSILON } from "@/lib/inventory/round";
import { apportion, qualityStatus, type QualityStatus } from "@/lib/dyeing/loss";
import { lossRowsFor } from "@/lib/dyeing/tracking-server";
import { isBillable } from "@/lib/dyeing/billable";
import { BLOCKED_TEXT, deliveryLineError, releaseFor, shareAvailability, shareKey, type Blocked } from "@/lib/dyeing/delivery";

const num = (v: unknown) => Number(v ?? 0);
const nQty = (n: number) => (Math.round((Number(n) || 0) * 1e6) / 1e6).toFixed(6);
const fail = (m: string): never => { throw new LedgerValidationError(m); };
const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuid = (v: unknown): v is string => typeof v === "string" && uuidRe.test(v);
const str = (v: unknown, n: number) => (v == null || String(v).trim() === "" ? null : String(v).trim().slice(0, n));
const isDay = (v: unknown): v is string => {
  const m = typeof v === "string" ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(v) : null;
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dim = [31, y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][mo - 1];
  return mo >= 1 && mo <= 12 && d >= 1 && d <= dim;
};

export const DELIVERY_INVOICE_RELATION = "delivery_invoice";

/* ───────────────────────────── what can be delivered ───────────────────────────── */

export type ShareRow = {
  batchId: string; batchNo: string | null; lotId: string; lotNo: string | null; sourceLotNo: string | null; itemName: string; uom: string | null;
  outQty: number; delivered: number; rerunTaken: number; remaining: number; available: number; blocked: Blocked; blockedText: string | null;
  quality: QualityStatus; endedAt: Date | null; label: string;
  challan?: ShareInfo;
};

/** Every finished load of this customer, split over its source lots, with what may be delivered from each share right now. */
export async function deliverableFor(orgId: string, partyId: string): Promise<ShareRow[]> {
  if (!isUuid(partyId)) fail("That customer is not valid.");
  const loads = await db.select({ id: processBatches.id, batchNo: processBatches.batchNo, inQty: processBatches.actualInQty, outQty: processBatches.actualOutQty, endedAt: processBatches.endedAt, dyeLotId: processBatches.dyeLotId })
    .from(processBatches)
    .where(and(eq(processBatches.orgId, orgId), eq(processBatches.ownerPartyId, partyId), eq(processBatches.status, "Done"), sql`${processBatches.actualOutQty} is not null`));
  if (!loads.length) return [];
  const ids = loads.map(l => l.id);
  const [sources, checks, reruns, delivered] = await Promise.all([
    db.select({ batchId: processBatchLots.batchId, lotId: processBatchLots.lotId, qty: processBatchLots.qty, outQty: processBatchLots.outQty, lotNo: inventoryLots.lotNo, sourceLotNo: inventoryLots.sourceLotNo, itemName: apItems.name, uom: apItems.baseUom })
      .from(processBatchLots).innerJoin(inventoryLots, eq(inventoryLots.id, processBatchLots.lotId)).innerJoin(apItems, eq(apItems.id, inventoryLots.itemId))
      .where(and(eq(processBatchLots.orgId, orgId), inArray(processBatchLots.batchId, ids))),
    db.select({ batchId: loadChecks.batchId, name: loadChecks.name, result: loadChecks.result, checkedAt: loadChecks.checkedAt })
      .from(loadChecks).where(and(eq(loadChecks.orgId, orgId), inArray(loadChecks.batchId, ids))).orderBy(asc(loadChecks.checkedAt)),
    // Re-runs of these loads that are still live: the goods they took are in the machine again, not deliverable from the original.
    db.select({ of: processBatches.rerunOfId, lotId: processBatchLots.lotId, qty: sql<string>`sum(${processBatchLots.qty})` })
      .from(processBatches).innerJoin(processBatchLots, eq(processBatchLots.batchId, processBatches.id))
      .where(and(eq(processBatches.orgId, orgId), inArray(processBatches.rerunOfId, ids), eq(processBatches.fromReturn, false), inArray(processBatches.status, ["Planned", "Running", "Done"])))
      .groupBy(processBatches.rerunOfId, processBatchLots.lotId),
    db.select({ batchId: customerDeliveryLines.batchId, lotId: customerDeliveryLines.lotId, qty: sql<string>`sum(${customerDeliveryLines.qtyOut})` })
      .from(customerDeliveryLines).innerJoin(customerDeliveries, eq(customerDeliveries.id, customerDeliveryLines.deliveryId))
      .where(and(eq(customerDeliveryLines.orgId, orgId), inArray(customerDeliveryLines.batchId, ids), eq(customerDeliveries.status, "Posted")))
      .groupBy(customerDeliveryLines.batchId, customerDeliveryLines.lotId),
  ]);
  const noReport = await waitingForReport(orgId, partyId, loads, checks);
  const rows: ShareRow[] = [];
  for (const ld of loads) {
    const srcs = sources.filter(s => s.batchId === ld.id);
    const quality = qualityStatus(checks.filter(c => c.batchId === ld.id));
    for (const part of apportion(num(ld.inQty), num(ld.outQty), srcs.map(s => ({ lotId: s.lotId, qty: num(s.qty), outQty: s.outQty == null ? null : num(s.outQty) })))) {
      const s = srcs.find(x => x.lotId === part.lotId)!;
      const rerunTaken = roundQty(num(reruns.find(r => r.of === ld.id && r.lotId === part.lotId)?.qty));
      const done = roundQty(num(delivered.find(d => d.batchId === ld.id && d.lotId === part.lotId)?.qty));
      const a = shareAvailability({ finished: true, quality, outShare: part.outQty, rerunTaken, delivered: done, reportMissing: noReport.has(ld.id) });
      if (a.remaining <= 0 && part.outQty > 0 && done <= 0 && rerunTaken <= 0) continue;
      rows.push({
        batchId: ld.id, batchNo: ld.batchNo, lotId: part.lotId, lotNo: s.lotNo, sourceLotNo: s.sourceLotNo, itemName: s.itemName, uom: s.uom,
        outQty: part.outQty, delivered: done, rerunTaken, remaining: a.remaining, available: a.available, blocked: a.blocked,
        blockedText: a.blocked ? BLOCKED_TEXT[a.blocked] : null, quality, endedAt: ld.endedAt,
        label: `Lot ${s.lotNo ?? ""} (batch ${ld.batchNo ?? ""})`,
      });
    }
  }
  const info = await shareInfo(orgId, partyId, rows);
  for (const r of rows) r.challan = info.get(shareKey(r.batchId, r.lotId));
  return rows.sort((a, b) => String(a.lotNo).localeCompare(String(b.lotNo)) || String(a.batchNo).localeCompare(String(b.batchNo)));
}

/* ───────────────────────────── posting a delivery ───────────────────────────── */

export type DeliveryInput = { partyId?: unknown; date?: unknown; ref?: unknown; note?: unknown; vehicle?: unknown; driver?: unknown; lines?: { batchId?: unknown; lotId?: unknown; qty?: unknown; rolls?: unknown }[] };
type Take = { locationId: string; qty: number };

export async function postDelivery(orgId: string, input: DeliveryInput, actorId: string | null) {
  if (!isUuid(input.partyId)) fail("Choose the customer these goods belong to.");
  if (!isDay(input.date)) fail("Give the delivery date as a real day (YYYY-MM-DD).");
  if (!Array.isArray(input.lines) || !input.lines.length) fail("Choose at least one lot to deliver.");
  if (input.lines!.length > 200) fail("That is too many lines for one delivery.");
  const lines = input.lines!.map(l => ({ batchId: String(l?.batchId ?? ""), lotId: String(l?.lotId ?? ""), qty: roundQty(Number(l?.qty)) }));
  if (lines.some(l => !isUuid(l.batchId) || !isUuid(l.lotId))) fail("One of the lines is not valid.");
  const partyId = String(input.partyId);
  const [party] = await db.select({ id: parties.id, name: parties.name }).from(parties).where(and(eq(parties.id, partyId), eq(parties.orgId, orgId), eq(parties.partyType, "customer"))).limit(1);
  if (!party) fail("That customer was not found.");

  // What is deliverable is recomputed here, never taken from the browser.
  const rows = await deliverableFor(orgId, partyId);
  const avail = new Map(rows.map(r => [shareKey(r.batchId, r.lotId), { available: r.available, blocked: r.blocked, label: r.label }]));
  const why = deliveryLineError(lines, avail);
  if (why) fail(why);

  const lotIds = [...new Set(lines.map(l => l.lotId))];
  const lotRows = await db.select({ id: inventoryLots.id, itemId: inventoryLots.itemId, lotNo: inventoryLots.lotNo, owner: inventoryLots.ownerPartyId, remaining: inventoryLots.remainingQty, status: inventoryLots.status })
    .from(inventoryLots).where(and(eq(inventoryLots.orgId, orgId), inArray(inventoryLots.id, lotIds)));
  const lotBy = new Map(lotRows.map(l => [l.id, l]));
  for (const id of lotIds) {
    const l = lotBy.get(id);
    if (!l) fail("One of the lots was not found.");
    if (l!.owner !== partyId) fail(`Lot ${l!.lotNo ?? ""} does not belong to ${party!.name}.`);
  }

  const rolls = input.lines!.map(l => (l?.rolls == null || String(l.rolls).trim() === "" ? null : Number(l.rolls)));
  if (rolls.some(r => r !== null && (!Number.isInteger(r) || r < 0 || r > 100000))) fail("Rolls must be a whole number.");
  // What the challan prints, worked out before anything is written.
  const info = new Map(rows.map(r => [shareKey(r.batchId, r.lotId), r.challan]));
  const challans: (ChallanLine | null)[] = lines.map((l, i) => {
    const s = info.get(shareKey(l.batchId, l.lotId));
    if (!s) return null;
    const { greyTotal, effectiveOut, deliveredBefore, greyBefore, rollsLeft, ...refs } = s;
    return { ...refs, rolls: rolls[i], grey: greyPart(greyTotal, effectiveOut, deliveredBefore, l.qty, greyBefore) };
  });

  for (const [i, l] of lines.entries()) {
    const left = info.get(shareKey(l.batchId, l.lotId))?.rollsLeft;
    if (rolls[i] !== null && left != null && rolls[i]! > left) fail(`Only ${left} rolls of one of these lines are left to send.`);
  }

  // How much of each LOT every line frees, from the lot's overall yield and what earlier deliveries already freed.
  // First-pass goods and rework of returned goods are worked out apart, each from its own yield and deliveries.
  const reworkIds = new Set((await db.select({ id: processBatches.id }).from(processBatches)
    .where(and(eq(processBatches.orgId, orgId), inArray(processBatches.id, lines.map(l => l.batchId)), sql`${processBatches.reworkLineId} is not null`))).map(r => r.id));
  const lineRel: number[] = new Array(lines.length).fill(0);
  for (const stream of ["first", "rework"] as const) {
    const mine = (l: (typeof lines)[number]) => reworkIds.has(l.batchId) === (stream === "rework");
    const ids = [...new Set(lines.filter(mine).map(l => l.lotId))];
    if (!ids.length) continue;
    const yields = new Map((await lossRowsFor(orgId, ids, stream)).map(r => [r.lotId, r]));
    const before = await db.select({ lotId: customerDeliveryLines.lotId, out: sql<string>`sum(${customerDeliveryLines.qtyOut})`, rel: sql<string>`sum(${customerDeliveryLines.releasedQty})` })
      .from(customerDeliveryLines).innerJoin(customerDeliveries, eq(customerDeliveries.id, customerDeliveryLines.deliveryId))
      .innerJoin(processBatches, eq(processBatches.id, customerDeliveryLines.batchId))
      .where(and(eq(customerDeliveryLines.orgId, orgId), inArray(customerDeliveryLines.lotId, ids), eq(customerDeliveries.status, "Posted"),
        stream === "rework" ? sql`${processBatches.reworkLineId} is not null` : sql`${processBatches.reworkLineId} is null`))
      .groupBy(customerDeliveryLines.lotId);
    for (const lotId of ids) {
      const idx = lines.map((l, i) => (l.lotId === lotId && mine(l) ? i : -1)).filter(i => i >= 0);
      const y = yields.get(lotId), b = before.find(x => x.lotId === lotId);
      const rel = releaseFor(idx.map(i => lines[i].qty), { loadedQty: y?.loadedQty ?? 0, finalQty: y?.finalQty ?? 0, deliveredBefore: num(b?.out), releasedBefore: num(b?.rel) });
      idx.forEach((i, k) => { lineRel[i] = rel[k]; });
    }
  }
  const totalFor = (lotId: string) => roundQty(lines.reduce((s, l, i) => s + (l.lotId === lotId ? lineRel[i] : 0), 0));
  for (const lotId of lotIds) {
    const total = totalFor(lotId), lot = lotBy.get(lotId)!;
    if (total > num(lot.remaining) + QTY_EPSILON) fail(`Lot ${lot.lotNo ?? ""} holds ${num(lot.remaining)} but this delivery frees ${total}. Check the lot before delivering.`);
  }

  // Where it was physically, taken in order. A gap in the recorded placements is drift, never a reason to refuse goods leaving.
  const placements = await placementsForLots(orgId, lotIds);
  const cursor = new Map(lotIds.map(id => [id, (placements.get(id) ?? []).filter(p => num(p.qty) > 0).map(p => ({ locationId: p.locationId, qty: num(p.qty) }))]));
  const takes: Take[][] = lines.map((l, i) => {
    let need = lineRel[i];
    const out: Take[] = [];
    for (const p of cursor.get(l.lotId)!) {
      if (need <= QTY_EPSILON) break;
      const q = Math.min(p.qty, need);
      if (q > QTY_EPSILON) { out.push({ locationId: p.locationId, qty: roundQty(q) }); p.qty = roundQty(p.qty - q); need = roundQty(need - q); }
    }
    return out;
  });

  const deliveryNo = await nextDocNumber(orgId, "CustomerDelivery");
  const [head] = await db.insert(customerDeliveries).values({
    orgId, deliveryNo, partyId, deliveryDate: input.date as string, ref: str(input.ref, 64), note: str(input.note, 255), createdBy: actorId,
    vehicle: str(input.vehicle, 40), driver: str(input.driver, 80),
  } as any).returning({ id: customerDeliveries.id });
  const undo = async (claimed: { lotId: string; qty: number }[], taken: { lotId: string; locationId: string; qty: number }[]) => {
    for (const t of taken) await placeQty(orgId, t.lotId, t.locationId, t.qty).catch(e => console.error("[delivery] could not put a placement back:", t, e));
    for (const c of claimed) await giveBack(orgId, c.lotId, c.qty);
    await db.delete(inventoryMovements).where(and(eq(inventoryMovements.orgId, orgId), eq(inventoryMovements.refId, head.id))).catch(() => {});
    await db.delete(customerDeliveries).where(eq(customerDeliveries.id, head.id)).catch(e => console.error("[delivery] COULD NOT remove the delivery after a failure:", head.id, e));
  };
  try {
    await db.insert(customerDeliveryLines).values(lines.map((l, i) => ({
      orgId, deliveryId: head.id, batchId: l.batchId, lotId: l.lotId, qtyOut: nQty(l.qty), releasedQty: nQty(lineRel[i]), lossQty: nQty(lineRel[i] - l.qty), placements: takes[i], challan: challans[i],
    })) as any);
  } catch (e) { await db.delete(customerDeliveries).where(eq(customerDeliveries.id, head.id)).catch(() => {}); throw e; }

  // Someone may have sent these goods back to a machine, or delivered them, since they were counted above.
  const mineNow = new Set(lines.map(l => shareKey(l.batchId, l.lotId)));
  const clash = (await deliverableFor(orgId, partyId)).some(r => mineNow.has(shareKey(r.batchId, r.lotId)) && r.delivered + r.rerunTaken > r.outQty + 1e-5);
  if (clash) {
    await db.delete(customerDeliveries).where(eq(customerDeliveries.id, head.id));
    fail("Someone else just delivered or re-ran these goods. Reload and try again; nothing was moved.");
  }

  // Claim each lot in one atomic statement, so two deliveries of the same lot cannot both take it.
  const claimed: { lotId: string; qty: number }[] = [];
  for (const lotId of lotIds) {
    const total = totalFor(lotId);
    const got = await db.update(inventoryLots).set({
      remainingQty: sql`${inventoryLots.remainingQty} - ${nQty(total)}`,
      status: sql`case when ${inventoryLots.remainingQty} - ${nQty(total)} <= 0 then 'Depleted' else 'Open' end`,
    }).where(and(eq(inventoryLots.id, lotId), eq(inventoryLots.orgId, orgId), sql`${inventoryLots.remainingQty} - ${nQty(total)} >= 0`)).returning({ id: inventoryLots.id });
    if (!got.length) { await undo(claimed, []); fail("A lot changed while you were delivering. Reload and try again; nothing was moved."); }
    claimed.push({ lotId, qty: total });
  }
  const taken: { lotId: string; locationId: string; qty: number }[] = [];
  try {
    for (const [i, l] of lines.entries()) for (const t of takes[i]) { await takeQty(orgId, l.lotId, t.locationId, t.qty); taken.push({ lotId: l.lotId, locationId: t.locationId, qty: t.qty }); }
    const moves = lines.flatMap((l, i) => {
      const lot = lotBy.get(l.lotId)!;
      const parts: { locationId: string | null; qty: number }[] = takes[i].length ? takes[i] : [{ locationId: null, qty: lineRel[i] }];
      return parts.map(t => ({
        orgId, itemId: lot.itemId, lotId: l.lotId, movementType: "deliver_owned", qty: nQty(-t.qty), unitCost: "0", totalCost: "0.0000", fromLocationId: t.locationId,
        refType: "CustomerDelivery", refId: head.id, entryId: null, movementDate: input.date as string, note: `Delivered to ${party!.name}${input.ref ? ` · ${String(input.ref)}` : ""}`, createdBy: actorId,
      }));
    });
    if (moves.length) await db.insert(inventoryMovements).values(moves as any);
  } catch (e) {
    console.error(`[delivery] ${deliveryNo} failed after claiming the lots; putting the quantity back`, e);
    await undo(claimed, taken);
    throw e;
  }
  return { id: head.id, deliveryNo, partyName: party!.name, lines: lines.length, outTotal: roundQty(lines.reduce((s, l) => s + l.qty, 0)) };
}

async function giveBack(orgId: string, lotId: string, qty: number) {
  await db.update(inventoryLots).set({ remainingQty: sql`${inventoryLots.remainingQty} + ${nQty(qty)}`, status: "Open" })
    .where(and(eq(inventoryLots.id, lotId), eq(inventoryLots.orgId, orgId)));
}

/* ───────────────────────────── invoiced state (derived) ───────────────────────────── */

/**
 * Which delivery lines a live service invoice covers (line id -> the invoice's entry id). Derived from the links alone, so deleting
 * the invoice frees the lines automatically. This module never reads the ledger: the invoice NUMBER is resolved by the routes
 * through lib/accounting/delivery-invoice.ts.
 */
export async function invoicedLines(orgId: string, deliveryIds: string[]): Promise<Map<string, { entryId: string }>> {
  const out = new Map<string, { entryId: string }>();
  if (!deliveryIds.length) return out;
  const rows = await db.select({ lineId: transactionLinks.fromLineId, entryId: transactionLinks.toId })
    .from(transactionLinks)
    .where(and(eq(transactionLinks.orgId, orgId), eq(transactionLinks.relation, DELIVERY_INVOICE_RELATION), eq(transactionLinks.fromType, "CustomerDelivery"), inArray(transactionLinks.fromId, deliveryIds)));
  for (const r of rows) if (r.lineId) out.set(r.lineId, { entryId: r.entryId });
  return out;
}

/* ───────────────────────────── void ───────────────────────────── */

/** Goods that have come back for rework must stay accounted for: a delivery they were returned against cannot be voided. */
async function returnsBlockingVoid(orgId: string, lines: { id: string; lotId: string; batchId: string; qtyOut: string }[]): Promise<string | null> {
  const lotIds = [...new Set(lines.map(l => l.lotId))];
  if (!lotIds.length) return null;
  // Goods that predate the app came back against no delivery, so they never hold one.
  const back = await db.select({ lotId: reworkLines.lotId, lineId: reworkLines.deliveryLineId, batchId: reworkLines.originalBatchId, qty: reworkLines.weightReceived, over: reworkLines.overQty })
    .from(reworkLines).innerJoin(clientReceipts, eq(clientReceipts.id, reworkLines.receiptId))
    .where(and(eq(reworkLines.orgId, orgId), inArray(reworkLines.lotId, lotIds), eq(reworkLines.noOriginal, false), eq(clientReceipts.status, "Posted")));
  if (!back.length) return null;
  // First-pass goods and reworked goods are counted apart: sending reworked goods out again does not cover what came back
  // from the first pass, or the same goods could be delivered twice.
  const sent = await db.select({ lotId: customerDeliveryLines.lotId, batchId: customerDeliveryLines.batchId, qty: customerDeliveryLines.qtyOut })
    .from(customerDeliveryLines).innerJoin(customerDeliveries, eq(customerDeliveries.id, customerDeliveryLines.deliveryId))
    .where(and(eq(customerDeliveryLines.orgId, orgId), inArray(customerDeliveryLines.lotId, lotIds), eq(customerDeliveries.status, "Posted")));
  const batchIds = [...new Set([...sent.map(x => x.batchId), ...lines.map(l => l.batchId), ...back.map(r => r.batchId)].filter(Boolean))] as string[];
  const reworked = new Set(!batchIds.length ? [] : (await db.select({ id: processBatches.id }).from(processBatches)
    .where(and(eq(processBatches.orgId, orgId), inArray(processBatches.id, batchIds), sql`${processBatches.reworkLineId} is not null`))).map(x => x.id));
  const stream = (batchId: string | null) => !!batchId && reworked.has(batchId);
  const named = back.some(r => r.lineId && lines.some(l => l.id === r.lineId));
  const short = lines.some(line => {
    const same = (r: { lotId: string; batchId: string | null }) => r.lotId === line.lotId && stream(r.batchId) === stream(line.batchId);
    const came = back.filter(same).reduce((s, r) => s + num(r.qty) - num(r.over), 0);
    const left = sent.filter(same).reduce((s, r) => s + num(r.qty), 0) - lines.filter(same).reduce((s, r) => s + num(r.qtyOut), 0);
    return came > QTY_EPSILON && came > left + QTY_EPSILON;
  });
  return named || short ? "Some of these goods have come back for rework. Void that rework return first." : null;
}


/** Undo a delivery: the quantity and placements go back exactly, the movements are removed. Refused once invoiced. */
export async function voidDelivery(orgId: string, id: string) {
  if (!isUuid(id)) fail("Delivery not found.");
  const [d] = await db.select().from(customerDeliveries).where(and(eq(customerDeliveries.id, id), eq(customerDeliveries.orgId, orgId))).limit(1);
  if (!d) return fail("Delivery not found.");
  if (d!.status === "Void") fail("That delivery is already void.");
  const lines = await db.select().from(customerDeliveryLines).where(and(eq(customerDeliveryLines.deliveryId, id), eq(customerDeliveryLines.orgId, orgId)));
  const inv = await invoicedLines(orgId, [id]);
  if (inv.size) fail("This delivery is on an invoice. Delete that invoice first.");
  const returned = await returnsBlockingVoid(orgId, lines);
  if (returned) fail(returned);
  // Claim the void first so two clicks cannot both put the quantity back.
  const claimed = await db.update(customerDeliveries).set({ status: "Void", updatedAt: new Date() })
    .where(and(eq(customerDeliveries.id, id), eq(customerDeliveries.orgId, orgId), eq(customerDeliveries.status, "Posted"))).returning({ id: customerDeliveries.id });
  if (!claimed.length) fail("That delivery was changed by someone else. Reload it.");
  try {
    for (const l of lines) {
      await giveBack(orgId, l.lotId, num(l.releasedQty));
      for (const p of (l.placements as Take[] | null) ?? []) await placeQty(orgId, l.lotId, p.locationId, p.qty);
    }
    await db.delete(inventoryMovements).where(and(eq(inventoryMovements.orgId, orgId), eq(inventoryMovements.refId, id), eq(inventoryMovements.refType, "CustomerDelivery")));
  } catch (e) {
    console.error(`[delivery] void of ${d!.deliveryNo} FAILED part-way; check the lots of that delivery`, e);
    throw e;
  }
  return { id };
}

/* ───────────────────────────── lists and the delivery note ───────────────────────────── */

/** The newest 500, or every one of a period when it is given. */
export async function listDeliveries(orgId: string, f: { partyId?: string | null; from?: string; to?: string } = {}) {
  const conds = [eq(customerDeliveries.orgId, orgId)];
  if (f.from && f.to) conds.push(sql`${customerDeliveries.deliveryDate} between ${f.from}::date and ${f.to}::date`);
  if (f.partyId) { if (!isUuid(f.partyId)) fail("That customer is not valid."); conds.push(eq(customerDeliveries.partyId, f.partyId)); }
  const rows = await db.select({
    id: customerDeliveries.id, deliveryNo: customerDeliveries.deliveryNo, deliveryDate: customerDeliveries.deliveryDate, ref: customerDeliveries.ref, status: customerDeliveries.status,
    partyId: customerDeliveries.partyId, partyName: parties.name, note: customerDeliveries.note,
    lineCount: sql<number>`(select count(*)::int from customer_delivery_lines l where l.delivery_id = ${customerDeliveries.id})`,
    outTotal: sql<string>`coalesce((select sum(l.qty_out) from customer_delivery_lines l where l.delivery_id = ${customerDeliveries.id}), 0)`,
  }).from(customerDeliveries).leftJoin(parties, eq(parties.id, customerDeliveries.partyId)).where(and(...conds)).orderBy(desc(customerDeliveries.deliveryDate), desc(customerDeliveries.createdAt)).limit(f.from && f.to ? 20_000 : 500);
  const inv = await invoicedLines(orgId, rows.map(r => r.id));
  // Only lines that are billed count towards "invoiced".
  const lineIds = rows.length ? await db.select({ id: customerDeliveryLines.id, d: customerDeliveryLines.deliveryId, reworkLineId: processBatches.reworkLineId, fault: reworkLines.fault, charge: reworkLines.charge })
    .from(customerDeliveryLines).innerJoin(processBatches, eq(processBatches.id, customerDeliveryLines.batchId))
    .leftJoin(reworkLines, and(eq(reworkLines.id, processBatches.reworkLineId), eq(reworkLines.orgId, orgId)))
    .where(and(eq(customerDeliveryLines.orgId, orgId), inArray(customerDeliveryLines.deliveryId, rows.map(r => r.id)))) : [];
  return rows.map(r => {
    // A line already on an invoice stays counted even if the charge is switched off later.
    const mine = lineIds.filter(l => l.d === r.id && (isBillable(l) || inv.has(l.id)));
    const done = mine.filter(l => inv.has(l.id));
    return { ...r, outTotal: num(r.outTotal), billableLines: mine.length, invoicedLines: done.length, invoiced: mine.length > 0 && done.length === mine.length, invoiceEntryId: done[0] ? inv.get(done[0].id)!.entryId : null };
  });
}

/** One delivery as the delivery note shows it: our lot and the customer's own lot number, the load, in, out, loss, checks. */
export async function deliveryNote(orgId: string, id: string) {
  if (!isUuid(id)) fail("Delivery not found.");
  const [d] = await db.select({ d: customerDeliveries, partyName: parties.name }).from(customerDeliveries).leftJoin(parties, eq(parties.id, customerDeliveries.partyId))
    .where(and(eq(customerDeliveries.id, id), eq(customerDeliveries.orgId, orgId))).limit(1);
  if (!d) return fail("Delivery not found.");
  const lines = await db.select({
    id: customerDeliveryLines.id, batchId: customerDeliveryLines.batchId, lotId: customerDeliveryLines.lotId, qtyOut: customerDeliveryLines.qtyOut, released: customerDeliveryLines.releasedQty, loss: customerDeliveryLines.lossQty,
    lotNo: inventoryLots.lotNo, sourceLotNo: inventoryLots.sourceLotNo, itemName: apItems.name, uom: apItems.baseUom, descriptor: inventoryLots.descriptor, batchNo: processBatches.batchNo,
    reworkLineId: processBatches.reworkLineId, challan: customerDeliveryLines.challan,
  }).from(customerDeliveryLines).innerJoin(inventoryLots, eq(inventoryLots.id, customerDeliveryLines.lotId)).innerJoin(apItems, eq(apItems.id, inventoryLots.itemId))
    .innerJoin(processBatches, eq(processBatches.id, customerDeliveryLines.batchId))
    .where(and(eq(customerDeliveryLines.deliveryId, id), eq(customerDeliveryLines.orgId, orgId)));
  const batchIds = [...new Set(lines.map(l => l.batchId))];
  const checks = batchIds.length ? await db.select({ batchId: loadChecks.batchId, name: loadChecks.name, result: loadChecks.result, value: loadChecks.value, checkedAt: loadChecks.checkedAt })
    .from(loadChecks).where(and(eq(loadChecks.orgId, orgId), inArray(loadChecks.batchId, batchIds))).orderBy(asc(loadChecks.checkedAt)) : [];
  const latest = (batchId: string) => {
    const m = new Map<string, { name: string; result: string; value: string | null }>();
    for (const c of checks.filter(x => x.batchId === batchId)) m.set(c.name.trim().toLowerCase(), { name: c.name, result: c.result, value: c.value });
    return [...m.values()];
  };
  const inv = await invoicedLines(orgId, [id]);
  const out = lines.map(l => {
    const qtyOut = num(l.qtyOut), released = num(l.released);
    return { ...l, challan: l.challan as ChallanLine | null, rework: !!l.reworkLineId, qtyOut, released, loss: num(l.loss), lossPct: released > 0 ? Math.round(((released - qtyOut) / released) * 1e6) / 1e4 : null, checks: latest(l.batchId), invoiceEntryId: inv.get(l.id)?.entryId ?? null };
  });
  return {
    id: d!.d.id, deliveryNo: d!.d.deliveryNo, deliveryDate: d!.d.deliveryDate, ref: d!.d.ref, note: d!.d.note, vehicle: d!.d.vehicle, driver: d!.d.driver, status: d!.d.status, partyName: d!.partyName, from: await letterhead(orgId),
    lines: out, totals: { qtyOut: roundQty(out.reduce((s, l) => s + l.qtyOut, 0)), released: roundQty(out.reduce((s, l) => s + l.released, 0)), loss: roundQty(out.reduce((s, l) => s + l.loss, 0)) },
  };
}
