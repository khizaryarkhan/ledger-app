/**
 * Rework returns, database half (rules are pure, in rework.ts).
 *
 * Custody only: nothing here posts, costs anything or touches our own stock. A return is a client_receipts row (kind
 * "rework", so one gate pass can never be taken twice) plus its lines; the weight goes back on the ORIGINAL lot (or a new
 * lot for goods delivered before the app). neon-http has no transactions: everything is validated before the first write,
 * and a failure part-way undoes what this call did.
 */

import { db } from "@/db";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import {
  apItems, clientReceipts, customerDeliveries, customerDeliveryLines, inventoryLots, inventoryMovements,
  lotJobCards, lotReceiving, lotRelots, parties, processBatches, processBatchLots, reworkLines, reworkReasons, shades, workCentres,
} from "@/db/schema";
import { LedgerValidationError } from "@/lib/ledger";
import { nextDocNumber } from "@/lib/accounting/numbering";
import { allocatedByLot, commitReceipt, recalcItemCache } from "@/lib/inventory/valuation";
import { placementsForLots, placeQty, resolveLocationId, takeQty } from "@/lib/inventory/locations";
import { QTY_EPSILON, roundQty } from "@/lib/inventory/round";
import { assertGatePassFree } from "@/lib/dyeing/owned-stock-server";
import { receivingSettingsFor } from "@/lib/dyeing/receiving-server";
import { listShades, requireExporter } from "@/lib/dyeing/shades-server";
import { lineFigures, weightDifference } from "@/lib/dyeing/receiving";
import {
  REWORK_REASONS, chargeError, hasOriginal, overReturn, pendingRework, rerunCodeFor, reworkError,
  type ReworkInput, type ReworkLine,
} from "@/lib/dyeing/rework";

const num = (v: unknown) => Number(v ?? 0);
const nQty = (n: number) => (Math.round((Number(n) || 0) * 1e6) / 1e6).toFixed(6);
const fail = (m: string): never => { throw new LedgerValidationError(m); };
/** The dye lots a received lot is in (0176), as text. Table names are written out: see the correlated-subquery rule. */
const dyeLotNos = sql<string | null>`(select string_agg(d.dye_lot_no, ', ') from dye_lot_lines l join dye_lots d on d.id = l.dye_lot_id where l.lot_id = inventory_lots.id)`;
const isUuid = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const text = (v: unknown) => String(v ?? "").trim() || null;

// ── reasons ──

export async function listReworkReasons(orgId: string): Promise<string[]> {
  const rows = await db.select({ name: reworkReasons.name }).from(reworkReasons).where(eq(reworkReasons.orgId, orgId)).orderBy(asc(reworkReasons.name));
  return [...REWORK_REASONS, ...rows.map(r => r.name)];
}

/** Admin only (the route checks). */
export async function addReworkReason(orgId: string, raw: unknown) {
  const name = String(raw ?? "").trim().replace(/\s+/g, " ");
  if (!name) fail("Name the reason.");
  if (name.length > 60) fail("Keep the reason under 60 characters.");
  if ((await listReworkReasons(orgId)).some(r => r.toLowerCase() === name.toLowerCase())) fail("That reason is already on the list.");
  await db.insert(reworkReasons).values({ orgId, name, nameKey: name.toLowerCase() }).onConflictDoNothing();
  return { reasons: await listReworkReasons(orgId) };
}

// ── what can be returned ──

/** Delivered and earlier-returned kilograms per lot. Returns already recorded as over are counted in full. */
async function sentAndBack(orgId: string, lotIds: string[]) {
  const [sent, back] = lotIds.length ? await Promise.all([
    db.select({ lotId: customerDeliveryLines.lotId, qty: sql<string>`sum(${customerDeliveryLines.qtyOut})` })
      .from(customerDeliveryLines).innerJoin(customerDeliveries, eq(customerDeliveries.id, customerDeliveryLines.deliveryId))
      .where(and(eq(customerDeliveryLines.orgId, orgId), inArray(customerDeliveryLines.lotId, lotIds), eq(customerDeliveries.status, "Posted")))
      .groupBy(customerDeliveryLines.lotId),
    db.select({ lotId: reworkLines.lotId, qty: sql<string>`sum(${reworkLines.weightReceived})` })
      .from(reworkLines).innerJoin(clientReceipts, eq(clientReceipts.id, reworkLines.receiptId))
      .where(and(eq(reworkLines.orgId, orgId), inArray(reworkLines.lotId, lotIds), eq(clientReceipts.status, "Posted"), eq(reworkLines.noOriginal, false)))
      .groupBy(reworkLines.lotId),
  ]) : [[], []];
  return {
    sent: new Map(sent.map(r => [r.lotId, num(r.qty)])),
    back: new Map(back.map(r => [r.lotId, num(r.qty)])),
  };
}

/** The exporter's lots matching a lot number (ours, theirs or a dye lot), with what was delivered from each. */
export async function searchReturnable(orgId: string, partyId: unknown, q: unknown) {
  const pid = await requireExporter(orgId, partyId);
  const term = `%${String(q ?? "").trim().replace(/[\\%_]/g, "\\$&")}%`;
  const lots = await db.select({
    lotId: inventoryLots.id, lotNo: inventoryLots.lotNo, sourceLotNo: inventoryLots.sourceLotNo, itemName: apItems.name,
    shade: shades.name, cardShade: lotJobCards.shade, dyeLot: dyeLotNos,
  }).from(inventoryLots)
    .innerJoin(apItems, eq(apItems.id, inventoryLots.itemId))
    .leftJoin(lotReceiving, eq(lotReceiving.lotId, inventoryLots.id))
    .leftJoin(shades, eq(shades.id, lotReceiving.shadeId))
    .leftJoin(lotJobCards, eq(lotJobCards.lotId, inventoryLots.id))
    .where(and(eq(inventoryLots.orgId, orgId), eq(inventoryLots.ownerPartyId, pid),
      sql`(${inventoryLots.lotNo} ilike ${term} or ${inventoryLots.sourceLotNo} ilike ${term} or ${dyeLotNos} ilike ${term})`))
    .orderBy(desc(inventoryLots.receivedDate)).limit(50);
  const ids = lots.map(l => l.lotId);
  const [figures, lines] = await Promise.all([
    sentAndBack(orgId, ids),
    ids.length ? db.select({
      id: customerDeliveryLines.id, lotId: customerDeliveryLines.lotId, qtyOut: customerDeliveryLines.qtyOut,
      deliveryNo: customerDeliveries.deliveryNo, date: customerDeliveries.deliveryDate, batchNo: processBatches.batchNo,
    }).from(customerDeliveryLines)
      .innerJoin(customerDeliveries, eq(customerDeliveries.id, customerDeliveryLines.deliveryId))
      .innerJoin(processBatches, eq(processBatches.id, customerDeliveryLines.batchId))
      .where(and(eq(customerDeliveryLines.orgId, orgId), inArray(customerDeliveryLines.lotId, ids), eq(customerDeliveries.status, "Posted")))
      .orderBy(desc(customerDeliveries.deliveryDate)) : Promise.resolve([]),
  ]);
  return lots.map(({ cardShade, ...l }) => ({
    ...l, shade: l.shade ?? cardShade, delivered: figures.sent.get(l.lotId) ?? 0, returned: figures.back.get(l.lotId) ?? 0,
    deliveryLines: lines.filter(x => x.lotId === l.lotId).map(x => ({ id: x.id, deliveryNo: x.deliveryNo, date: x.date, batchNo: x.batchNo, qty: num(x.qtyOut) })),
  }));
}

// ── receiving a return ──

type Planned = {
  line: ReworkLine; lotId: string | null; deliveryLineId: string | null; batchId: string | null;
  itemId: string; productType: string; shadeId: string | null; over: number;
};

/** Read-only: resolve every line to its lot, material and shade, and check the over-return reasons. */
async function planLines(orgId: string, partyId: string, lines: ReworkLine[]): Promise<Planned[]> {
  const shadeIds = new Set((await listShades(orgId, partyId)).map(s => s.id));
  const out: Planned[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i], n = `Line ${i + 1}`;
    if (!hasOriginal(line)) {
      const [item] = isUuid(line.itemId) ? await db.select().from(apItems).where(and(eq(apItems.orgId, orgId), eq(apItems.id, line.itemId))).limit(1) : [];
      if (!item?.customerMaterial) fail(`${n}: choose a customer material.`);
      if (item!.status === "Inactive") fail(`${n}: ${item!.name} is switched off.`);
      if (String(item!.baseUom ?? "").toLowerCase() !== "kg") fail(`${n}: ${item!.name} is not kept in kilograms.`);
      if (!shadeIds.has(String(line.shadeId))) fail(`${n}: that shade does not belong to this customer.`);
      out.push({ line, lotId: null, deliveryLineId: null, batchId: null, itemId: item!.id, productType: item!.productType, shadeId: String(line.shadeId), over: 0 });
      continue;
    }
    let lotId = text(line.lotId), batchId: string | null = null, deliveryLineId: string | null = null;
    if (line.deliveryLineId) {
      const [d] = isUuid(line.deliveryLineId) ? await db.select({ lotId: customerDeliveryLines.lotId, batchId: customerDeliveryLines.batchId, partyId: customerDeliveries.partyId, status: customerDeliveries.status })
        .from(customerDeliveryLines).innerJoin(customerDeliveries, eq(customerDeliveries.id, customerDeliveryLines.deliveryId))
        .where(and(eq(customerDeliveryLines.orgId, orgId), eq(customerDeliveryLines.id, line.deliveryLineId))).limit(1) : [];
      if (!d || d.status !== "Posted" || d.partyId !== partyId) fail(`${n}: that delivery line was not found for this customer.`);
      if (lotId && lotId !== d!.lotId) fail(`${n}: that delivery line is of another lot.`);
      lotId = d!.lotId; batchId = d!.batchId; deliveryLineId = String(line.deliveryLineId);
    }
    const [lot] = isUuid(lotId) ? await db.select({
      id: inventoryLots.id, itemId: inventoryLots.itemId, owner: inventoryLots.ownerPartyId, productType: apItems.productType,
      uom: apItems.baseUom, shadeId: lotReceiving.shadeId,
    }).from(inventoryLots).innerJoin(apItems, eq(apItems.id, inventoryLots.itemId)).leftJoin(lotReceiving, eq(lotReceiving.lotId, inventoryLots.id))
      .where(and(eq(inventoryLots.orgId, orgId), eq(inventoryLots.id, lotId))).limit(1) : [];
    if (!lot || lot.owner !== partyId) fail(`${n}: that lot is not this customer's goods.`);
    if (String(lot!.uom ?? "").toLowerCase() !== "kg") fail(`${n}: that lot is not kept in kilograms.`);
    if (!batchId) {
      // No delivery line named: the work to be done again is the latest finished first batch of the lot.
      const [b] = await db.select({ id: processBatches.id }).from(processBatches)
        .innerJoin(processBatchLots, eq(processBatchLots.batchId, processBatches.id))
        .where(and(eq(processBatches.orgId, orgId), eq(processBatchLots.lotId, lot!.id), eq(processBatches.status, "Done"),
          sql`${processBatches.rerunOfId} is null and ${processBatches.reworkLineId} is null`))
        .orderBy(desc(processBatches.endedAt)).limit(1);
      batchId = b?.id ?? null;
    }
    const shadeId = lot!.shadeId ?? (shadeIds.has(String(line.shadeId)) ? String(line.shadeId) : null);
    out.push({ line, lotId: lot!.id, deliveryLineId, batchId, itemId: lot!.itemId, productType: lot!.productType, shadeId, over: 0 });
  }

  const figures = await sentAndBack(orgId, [...new Set(out.map(p => p.lotId).filter((x): x is string => !!x))]);
  for (let i = 0; i < out.length; i++) {
    const p = out[i];
    if (!p.lotId) continue;
    const back = figures.back.get(p.lotId) ?? 0, weight = lineFigures(p.line).weightReceived;
    p.over = overReturn(weight, figures.sent.get(p.lotId) ?? 0, back);
    if (p.over && !text(p.line.overReason)) {
      fail(`Line ${i + 1}: this is ${p.over} kg more than was delivered less earlier returns. Give a reason to record it.`);
    }
    figures.back.set(p.lotId, roundQty(back + weight));   // lines of one receipt add up
  }
  return out;
}

export async function receiveReturn(orgId: string, input: ReworkInput, actorId: string | null) {
  const settings = await receivingSettingsFor(orgId);
  const why = reworkError(input, settings.weightLimitPct);
  if (why) fail(why);
  const partyId = await requireExporter(orgId, input.partyId);
  const [party] = await db.select({ id: parties.id, name: parties.name }).from(parties).where(and(eq(parties.orgId, orgId), eq(parties.id, partyId))).limit(1);
  const reasons = new Set(await listReworkReasons(orgId));
  input.lines!.forEach((l, i) => { if (!reasons.has(String(l.reason).trim())) fail(`Line ${i + 1}: choose the reason from the list.`); });
  const planned = await planLines(orgId, partyId, input.lines!);

  const ref = String(input.gatePassNo).trim();
  const { passKey, alreadyReceived } = await assertGatePassFree(orgId, party!, ref);
  const locationId = await resolveLocationId(orgId, null, { label: "Receiving location" });
  const receiptNo = await nextDocNumber(orgId, "ReworkReturn");
  const date = input.receivedDate!, expected = text(input.expectedDate);
  let head: { id: string };
  try {
    [head] = await db.insert(clientReceipts).values({
      orgId, receiptNo, partyId, receivedDate: date, clientRef: ref, gatePassKey: passKey, kind: "rework",
      gatePassDate: input.gatePassDate, receivedTime: text(input.receivedTime), expectedDate: expected,
      locationId, note: text(input.note), createdBy: actorId,
    } as any).returning({ id: clientReceipts.id });
  } catch (e: any) {
    if (e?.code === "23505" || /client_receipts_gate_pass_unique/.test(String(e?.message))) fail(alreadyReceived());
    throw e;
  }

  const undo: (() => Promise<unknown>)[] = [];
  const rows: (typeof reworkLines.$inferInsert)[] = [];
  const lotNos: (string | null)[] = [];
  try {
    for (let i = 0; i < planned.length; i++) {
      const p = planned[i], l = p.line, f = lineFigures(l), weight = f.weightReceived, diff = weightDifference(l, settings.weightLimitPct);
      let lotId = p.lotId;
      let priorCard: unknown = null;
      if (!lotId) {
        lotId = await commitReceipt(orgId, {
          itemId: p.itemId, qty: weight, unitCost: 0, productType: p.productType, sourceType: "rework", ownerPartyId: partyId,
          sourceLotNo: String(l.typedLotNo).trim(), packageCount: f.rollsReceived, receivedDate: date,
          refType: "ReworkReturn", refId: head.id, entryId: null, createdBy: actorId, note: `Returned by ${party!.name} · ${ref}`, locationId,
        });
        const made = lotId;
        undo.push(async () => {
          await db.delete(inventoryMovements).where(and(eq(inventoryMovements.orgId, orgId), eq(inventoryMovements.lotId, made)));
          await db.delete(inventoryLots).where(and(eq(inventoryLots.orgId, orgId), eq(inventoryLots.id, made)));
        });
        // Not a first receipt: the statement shows it as rework.
        await db.update(inventoryMovements).set({ movementType: "rework_return" }).where(and(eq(inventoryMovements.orgId, orgId), eq(inventoryMovements.lotId, made)));
        await db.insert(lotReceiving).values({ orgId, lotId: made, shadeId: p.shadeId });
        const [s] = await db.select({ name: shades.name }).from(shades).where(eq(shades.id, p.shadeId!)).limit(1);
        await db.insert(lotJobCards).values({ orgId, lotId: made, shade: s?.name ?? null, promisedDate: expected, updatedBy: actorId });
      } else {
        const id = lotId;
        await db.update(inventoryLots).set({ remainingQty: sql`${inventoryLots.remainingQty} + ${nQty(weight)}`, status: "Open" })
          .where(and(eq(inventoryLots.orgId, orgId), eq(inventoryLots.id, id)));
        undo.push(() => takeBack(orgId, id, weight));
        await placeQty(orgId, id, locationId, weight);
        undo.push(() => takeQty(orgId, id, locationId, weight));
        await db.insert(inventoryMovements).values({
          orgId, itemId: p.itemId, lotId: id, movementType: "rework_return", qty: nQty(weight), unitCost: "0", totalCost: "0.0000",
          toLocationId: locationId, refType: "ReworkReturn", refId: head.id, entryId: null, movementDate: date,
          note: `Returned by ${party!.name} · ${ref}`, createdBy: actorId,
        } as any);
        undo.push(() => db.delete(inventoryMovements).where(and(eq(inventoryMovements.orgId, orgId), eq(inventoryMovements.refId, head.id), eq(inventoryMovements.lotId, id))));
        if (expected) {
          // The new promise is on the lot's job card, so schedule and dashboard follow it; a void puts the old card back.
          const [card] = await db.select().from(lotJobCards).where(and(eq(lotJobCards.orgId, orgId), eq(lotJobCards.lotId, id))).limit(1);
          priorCard = { card: card ? { shade: card.shade, wash: card.wash, promisedDate: card.promisedDate, note: card.note } : null };
          await db.insert(lotJobCards).values({ orgId, lotId: id, promisedDate: expected, updatedBy: actorId })
            .onConflictDoUpdate({ target: lotJobCards.lotId, set: { promisedDate: expected, updatedBy: actorId, updatedAt: new Date() } });
          undo.push(() => restoreCard(orgId, id, priorCard));
        }
        await recalcItemCache(orgId, p.itemId);
      }
      const row: typeof reworkLines.$inferInsert = {
        orgId, receiptId: head.id, lineNo: i + 1, lotId: lotId!, deliveryLineId: p.deliveryLineId, originalBatchId: p.batchId,
        noOriginal: !p.lotId, itemId: p.itemId, shadeId: p.shadeId,
        rollsGate: f.rollsGate, weightGate: nQty(f.weightGate), method: f.method, rollsReceived: f.rollsReceived, weightReceived: nQty(weight),
        rolls: f.method === "rolls" ? String(l.rolls) : null,
        diffReason: diff?.flagged ? l.diffReason : null, diffNote: diff?.flagged ? text(l.diffNote) : null,
        reason: String(l.reason).trim(), fault: l.fault!, work: l.work!, overQty: nQty(p.over), overReason: p.over ? text(l.overReason) : null,
        priorCard: priorCard as any,
      };
      // Written with its stock, so an interrupted request does not leave weight on a lot with no line to show for it.
      await db.insert(reworkLines).values(row);
      rows.push(row);
      undo.push(() => db.delete(reworkLines).where(and(eq(reworkLines.orgId, orgId), eq(reworkLines.receiptId, head.id), eq(reworkLines.lineNo, row.lineNo))));
      const [lot] = await db.select({ no: inventoryLots.lotNo }).from(inventoryLots).where(eq(inventoryLots.id, lotId!)).limit(1);
      lotNos.push(lot?.no ?? null);
    }
  } catch (e) {
    console.error(`[rework] ${receiptNo} failed part-way; undoing what it did`, e);
    for (const u of undo.reverse()) await u().catch(c => console.error("[rework] COULD NOT undo part of it:", c));
    await db.delete(clientReceipts).where(eq(clientReceipts.id, head.id)).catch(c => console.error("[rework] header not removed:", head.id, c));
    for (const id of new Set(planned.map(p => p.itemId))) await recalcItemCache(orgId, id);
    throw e;
  }
  for (const id of new Set(planned.map(p => p.itemId))) await recalcItemCache(orgId, id);
  return { id: head.id, receiptNo, partyName: party!.name, lines: rows.length, lotNos };
}

const takeBack = (orgId: string, lotId: string, qty: number) => db.update(inventoryLots).set({
  remainingQty: sql`${inventoryLots.remainingQty} - ${nQty(qty)}`,
  status: sql`case when ${inventoryLots.remainingQty} - ${nQty(qty)} <= 0 then 'Depleted' else 'Open' end`,
}).where(and(eq(inventoryLots.orgId, orgId), eq(inventoryLots.id, lotId), sql`${inventoryLots.remainingQty} >= ${nQty(qty)}`)).returning({ id: inventoryLots.id });

async function restoreCard(orgId: string, lotId: string, prior: unknown) {
  if (!prior) return;
  const card = (prior as { card: Record<string, string | null> | null }).card;
  if (!card) await db.delete(lotJobCards).where(and(eq(lotJobCards.orgId, orgId), eq(lotJobCards.lotId, lotId)));
  else await db.update(lotJobCards).set({ ...card, updatedAt: new Date() }).where(and(eq(lotJobCards.orgId, orgId), eq(lotJobCards.lotId, lotId)));
}

// ── void ──

async function reworkHead(orgId: string, id: string) {
  const [r] = isUuid(id) ? await db.select().from(clientReceipts)
    .where(and(eq(clientReceipts.orgId, orgId), eq(clientReceipts.id, id), eq(clientReceipts.kind, "rework"))).limit(1) : [];
  if (!r) fail("Rework return not found.");
  return r!;
}

/** Undo a return. Only while untouched: no rework batch, and the returned goods still on their lot. */
export async function voidReturn(orgId: string, id: string) {
  const r = await reworkHead(orgId, id);
  if (r.status === "Void") fail("That return is already void.");
  const lines = await db.select().from(reworkLines).where(and(eq(reworkLines.orgId, orgId), eq(reworkLines.receiptId, id))).orderBy(desc(reworkLines.lineNo));
  if (lines.length) {
    const [batch] = await db.select({ no: processBatches.batchNo }).from(processBatches)
      .where(and(eq(processBatches.orgId, orgId), inArray(processBatches.reworkLineId, lines.map(l => l.id)), sql`${processBatches.status} <> 'Cancelled'`)).limit(1);
    if (batch) fail(`Batch ${batch.no ?? ""} is reworking these goods. Cancel it first; a finished batch means the return cannot be voided.`);
  }
  const lotIds = [...new Set(lines.map(l => l.lotId))];
  const lots = lotIds.length ? await db.select().from(inventoryLots).where(and(eq(inventoryLots.orgId, orgId), inArray(inventoryLots.id, lotIds))) : [];
  const held = await allocatedByLot(orgId, lotIds, null);
  for (const lotId of lotIds) {
    const lot = lots.find(x => x.id === lotId), mine = lines.filter(l => l.lotId === lotId);
    if (!lot) fail("A lot of this return no longer exists.");
    const back = roundQty(mine.reduce((s, l) => s + num(l.weightReceived), 0));
    // `held` includes this return's own waiting goods; everything else held must survive without them.
    if (num(lot!.remainingQty) + QTY_EPSILON < (held.get(lotId) ?? 0) || num(lot!.remainingQty) + QTY_EPSILON < back) {
      fail(`Some of the goods returned on lot ${lot!.lotNo ?? ""} have since been used, so the return cannot be voided.`);
    }
    if (mine.some(l => l.noOriginal)) {
      const [linked] = await db.select({ id: lotRelots.id }).from(lotRelots).where(and(eq(lotRelots.orgId, orgId), eq(lotRelots.fromLotId, lotId))).limit(1);
      const [planned] = await db.select({ id: processBatches.id }).from(processBatchLots).innerJoin(processBatches, eq(processBatches.id, processBatchLots.batchId))
        .where(and(eq(processBatchLots.orgId, orgId), eq(processBatchLots.lotId, lotId), sql`${processBatches.status} <> 'Cancelled'`)).limit(1);
      if (linked || planned || Math.abs(num(lot!.remainingQty) - num(lot!.origQty)) > QTY_EPSILON) fail(`Lot ${lot!.lotNo ?? ""} has been used since it was returned, so the return cannot be voided.`);
    }
  }
  // Claim the void first: it frees the gate pass number and the waiting goods, and two clicks cannot both run it.
  const claimed = await db.update(clientReceipts).set({ status: "Void" })
    .where(and(eq(clientReceipts.id, id), eq(clientReceipts.orgId, orgId), eq(clientReceipts.status, "Posted"))).returning({ id: clientReceipts.id });
  if (!claimed.length) fail("That return was changed by someone else. Reload it.");
  try {
    for (const l of lines) {
      if (l.noOriginal) {
        await db.delete(inventoryMovements).where(and(eq(inventoryMovements.orgId, orgId), eq(inventoryMovements.lotId, l.lotId)));
        await db.delete(inventoryLots).where(and(eq(inventoryLots.orgId, orgId), eq(inventoryLots.id, l.lotId)));
        continue;
      }
      const qty = num(l.weightReceived);
      if (!(await takeBack(orgId, l.lotId, qty)).length) throw new Error(`lot ${l.lotId} no longer holds ${qty}`);
      let left = qty;
      for (const p of (await placementsForLots(orgId, [l.lotId])).get(l.lotId) ?? []) {
        if (left <= QTY_EPSILON) break;
        left = roundQty(left - await takeQty(orgId, l.lotId, p.locationId, Math.min(left, num(p.qty))));
      }
      await restoreCard(orgId, l.lotId, l.priorCard);
    }
    await db.delete(inventoryMovements).where(and(eq(inventoryMovements.orgId, orgId), eq(inventoryMovements.refId, id)));
    for (const itemId of new Set(lines.map(l => l.itemId))) await recalcItemCache(orgId, itemId);
  } catch (e) {
    console.error(`[rework] void of ${r.receiptNo} FAILED part-way; check the lots of that return`, e);
    throw e;
  }
  return { id };
}

// ── list, fault and charge ──

export async function listReturns(orgId: string) {
  const heads = await db.select({
    id: clientReceipts.id, receiptNo: clientReceipts.receiptNo, receivedDate: clientReceipts.receivedDate, gatePassNo: clientReceipts.clientRef,
    expectedDate: clientReceipts.expectedDate, status: clientReceipts.status, partyName: parties.name, photoName: clientReceipts.photoName,
  }).from(clientReceipts).innerJoin(parties, eq(parties.id, clientReceipts.partyId))
    .where(and(eq(clientReceipts.orgId, orgId), eq(clientReceipts.kind, "rework")))
    .orderBy(desc(clientReceipts.receivedDate), desc(clientReceipts.createdAt)).limit(200);
  if (!heads.length) return [];
  const lines = await db.select({
    line: reworkLines, lotNo: inventoryLots.lotNo, sourceLotNo: inventoryLots.sourceLotNo, itemName: apItems.name, shade: shades.name,
  }).from(reworkLines)
    .innerJoin(apItems, eq(apItems.id, reworkLines.itemId))
    .leftJoin(inventoryLots, eq(inventoryLots.id, reworkLines.lotId))
    .leftJoin(shades, eq(shades.id, reworkLines.shadeId))
    .where(and(eq(reworkLines.orgId, orgId), inArray(reworkLines.receiptId, heads.map(h => h.id)))).orderBy(asc(reworkLines.lineNo));
  const batches = lines.length ? await db.select({ lineId: processBatches.reworkLineId, no: processBatches.batchNo, status: processBatches.status, qty: processBatches.plannedQty, fromReturn: processBatches.fromReturn })
    .from(processBatches).where(and(eq(processBatches.orgId, orgId), inArray(processBatches.reworkLineId, lines.map(l => l.line.id)))) : [];
  return heads.map(h => ({
    ...h,
    lines: lines.filter(l => l.line.receiptId === h.id).map(({ line, ...names }) => {
      const mine = batches.filter(b => b.lineId === line.id && b.status !== "Cancelled");
      const planned = mine.filter(b => b.fromReturn).reduce((s, b) => s + num(b.qty), 0);
      return {
        ...names, id: line.id, noOriginal: line.noOriginal, weight: num(line.weightReceived), rolls: line.rollsReceived, reason: line.reason,
        fault: line.fault, work: line.work, charge: line.charge, over: num(line.overQty), overReason: line.overReason,
        pending: h.status === "Posted" ? pendingRework(num(line.weightReceived), planned) : 0,
        batches: mine.map(b => ({ no: b.no, status: b.status })),
      };
    }),
  }));
}

async function liveLine(orgId: string, lineId: string) {
  const [r] = isUuid(lineId) ? await db.select({ line: reworkLines, status: clientReceipts.status, partyId: clientReceipts.partyId }).from(reworkLines)
    .innerJoin(clientReceipts, eq(clientReceipts.id, reworkLines.receiptId))
    .where(and(eq(reworkLines.orgId, orgId), eq(reworkLines.id, lineId))).limit(1) : [];
  if (!r) fail("That return line was not found.");
  if (r!.status !== "Posted") fail("That return is void.");
  return r!;
}

/** Whose fault it is, and whether the exporter is to be charged (stored only; nothing is invoiced). Admin only (the route checks). */
export async function setFault(orgId: string, lineId: string, body: any) {
  await liveLine(orgId, lineId);
  const fault = String(body?.fault ?? "");
  if (!["review", "dyer", "exporter"].includes(fault)) fail("Choose whose fault it is.");
  const charge = body?.charge === true;
  const bad = chargeError(fault, charge);
  if (bad) fail(bad);
  await db.update(reworkLines).set({ fault, charge }).where(and(eq(reworkLines.orgId, orgId), eq(reworkLines.id, lineId)));
  return { id: lineId, fault, charge };
}

// ── planning the rework batch ──

/** A batch that takes (part of) returned goods: a re-run of the original batch, holding the returned quantity. */
export async function planRework(orgId: string, lineId: string, input: { workCentreId?: unknown; qty?: unknown; plannedStart?: unknown; note?: unknown }, actorId: string | null) {
  const { line, partyId } = await liveLine(orgId, lineId);
  const plannedFor = async () => roundQty((await db.select({ qty: processBatches.plannedQty }).from(processBatches)
    .where(and(eq(processBatches.orgId, orgId), eq(processBatches.reworkLineId, lineId), eq(processBatches.fromReturn, true), sql`${processBatches.status} <> 'Cancelled'`)))
    .reduce((s, b) => s + num(b.qty), 0));
  const weight = num(line.weightReceived);
  const waiting = pendingRework(weight, await plannedFor());
  const qty = input.qty == null || input.qty === "" ? waiting : roundQty(Number(input.qty));
  if (!(waiting > 0)) fail("Everything returned on this line is already in a batch.");
  if (!(qty > 0) || qty > waiting + QTY_EPSILON) fail(`Enter a quantity up to the ${waiting} kg still waiting.`);
  const wcId = String(input.workCentreId ?? "");
  const [wc] = isUuid(wcId) ? await db.select().from(workCentres).where(and(eq(workCentres.id, wcId), eq(workCentres.orgId, orgId))).limit(1) : [];
  if (!wc) fail("Choose a machine.");
  if (wc!.status !== "Active") fail(`${wc!.name} is inactive.`);
  if (wc!.maxLoad != null && qty > num(wc!.maxLoad) + 1e-9) fail(`${wc!.name} takes at most ${num(wc!.maxLoad)} at once; plan it in several batches.`);
  const day = text(input.plannedStart);
  if (day && !/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(day)) fail("The planned date must be a real day (YYYY-MM-DD).");

  const batchNo = await nextDocNumber(orgId, "ProcessBatch");
  const now = new Date();
  const [b] = await db.insert(processBatches).values({
    orgId, batchNo, workCentreId: wcId, seq: 1, plannedQty: nQty(qty), status: "Planned", plannedStart: day, ownerPartyId: partyId,
    note: text(input.note)?.slice(0, 255) ?? null, reworkLineId: lineId, fromReturn: true,
    // The rework stays in the original's dye lot (0176).
    dyeLotId: line.originalBatchId ? sql`(select dye_lot_id from process_batches where id = ${line.originalBatchId})` : null,
    rerunOfId: line.originalBatchId, rerunReason: line.originalBatchId ? rerunCodeFor(line.reason) : null,
    createdBy: actorId, createdAt: now, updatedAt: now,
  } as any).returning({ id: processBatches.id, batchNo: processBatches.batchNo });
  try {
    await db.insert(processBatchLots).values({ orgId, batchId: b.id, lotId: line.lotId, qty: nQty(qty) });
    // Planned at the same moment by someone else: undo ours rather than book the returned goods twice.
    if (await plannedFor() > weight + QTY_EPSILON) fail("These goods were planned by someone else at the same time. Nothing was planned; try again.");
  } catch (e) {
    await db.delete(processBatches).where(eq(processBatches.id, b.id)).catch(c => console.error("[rework] COULD NOT remove the batch after a failed plan:", b.id, c));
    throw e;
  }
  return { id: b.id, batchNo: b.batchNo, qty };
}
