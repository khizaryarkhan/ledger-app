/**
 * Customer-owned stock and re-lotting — the database half (rules are pure, in ownership.ts).
 *
 * Neither operation posts a journal entry. Receiving a customer's goods moves quantity and place only, at
 * zero cost; a re-lot moves quantity between lots at the same unit cost, so value and the books are
 * unchanged. neon-http has no transactions: everything is validated before the first write, and a failure
 * part-way compensates (deletes what this call created) and logs loudly.
 */

import { db } from "@/db";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { apItems, clientReceipts, inventoryLots, inventoryMovements, lotRelots, parties, lotReceiving, reworkLines, dyeLotLines } from "@/db/schema";
import { LedgerValidationError } from "@/lib/ledger";
import { nextDocNumber } from "@/lib/accounting/numbering";
import { kindOf } from "@/lib/inventory/item-kinds";
import { allocatedByLot, commitReceipt, recalcItemCache, reachableSlices, reverseInventoryByEntry } from "@/lib/inventory/valuation";
import { ensureDefaultLocation, placementsForLots, placeQty, resolveLocationId, takeQty } from "@/lib/inventory/locations";
import { QTY_EPSILON, roundQty } from "@/lib/inventory/round";
import { clientReceiptError, relotError, type ClientReceiptInput, type RelotInput } from "@/lib/dyeing/ownership";
import { jobCardError, readJobCard } from "@/lib/dyeing/job-card";
import { parseRolls, rollTotal } from "@/lib/dyeing/rolls";
import { assertNotInDyeLot, dropUnusedDyeLot } from "@/lib/dyeing/dye-lot-links";
import { assertNoFreeRolls, insertRolls, rollsByLot } from "@/lib/dyeing/rolls-server";
import { carryCards, cardsByLot, insertCards } from "@/lib/dyeing/job-cards-server";
import { gatePassKey } from "@/lib/dyeing/receiving";
import { carryReceiving, receivingByLot } from "@/lib/dyeing/lot-receiving-server";

const num = (v: unknown) => Number(v ?? 0);
const nQty = (n: number) => (Math.round((Number(n) || 0) * 1e6) / 1e6).toFixed(6);
const n6 = nQty;
const n4 = (n: number) => (Math.round((Number(n) || 0) * 1e4) / 1e4).toFixed(4);
const fail = (m: string): never => { throw new LedgerValidationError(m); };

export type ClientReceiptCommand = ClientReceiptInput & { locationId?: string | null; note?: string | null };

/** What a gate pass adds to a receipt (receiving-server.ts). `afterLots` runs inside the compensation: if it throws, nothing stays. */
export type ReceiptExtras = {
  header?: { gatePassDate?: string | null; receivedTime?: string | null; expectedDate?: string | null; vehicle?: string | null; driver?: string | null };
  afterLots?: (lotIds: string[], receiptId: string) => Promise<void>;
};

/**
 * One gate pass number per exporter, shared by receipts and rework returns: compared ignoring capitals and spaces, voided
 * documents apart. The unique index is the real guard; this gives the words.
 */
export async function assertGatePassFree(orgId: string, party: { id: string; name: string }, ref: string | null) {
  const passKey = gatePassKey(ref);
  const alreadyReceived = (no?: string | null) =>
    `${party.name}'s gate pass ${ref} was already received as ${no ?? "an earlier receipt"}. Check it is not a second entry of the same delivery.`;
  if (passKey) {
    // Receipts from before 0174 may have no key, so their reference is normalised here the same way.
    const [dup] = await db.select({ id: clientReceipts.id, no: clientReceipts.receiptNo }).from(clientReceipts)
      .where(and(eq(clientReceipts.orgId, orgId), eq(clientReceipts.partyId, party.id), eq(clientReceipts.status, "Posted"),
        sql`coalesce(${clientReceipts.gatePassKey}, upper(regexp_replace(${clientReceipts.clientRef}, '[[:space:]]+', '', 'g'))) = ${passKey}`)).limit(1);
    if (dup) fail(alreadyReceived(dup.no));
  }
  return { passKey, alreadyReceived };
}

/** Receive goods a customer owns: one document, one owned lot per line, no journal entry, no cost. */
export async function postClientReceipt(orgId: string, raw: ClientReceiptCommand, actorId: string | null, extras: ReceiptExtras = {}) {
  // A line weighed roll by roll takes its quantity (and, unless said, its package count) from the list.
  const rollLists = (Array.isArray(raw.lines) ? raw.lines : []).map((l, i) => {
    const { rolls, error } = parseRolls(typeof l?.rolls === "string" ? l.rolls : "");
    if (error) fail(`Lot ${i + 1}: ${error}`);
    return rolls;
  });
  const input: ClientReceiptCommand = !rollLists.some(r => r.length) ? raw : {
    ...raw,
    lines: raw.lines!.map((l, i) => !rollLists[i].length ? l : {
      ...l, qty: rollTotal(rollLists[i]),
      packageCount: l.packageCount == null || l.packageCount === "" ? rollLists[i].length : l.packageCount,
    }),
  };
  const why = clientReceiptError(input);
  if (why) fail(why);

  const [party] = await db.select({ id: parties.id, name: parties.name }).from(parties)
    .where(and(eq(parties.id, String(input.partyId)), eq(parties.orgId, orgId), eq(parties.partyType, "customer"))).limit(1);
  if (!party) fail("That customer was not found.");

  const lines = input.lines!;
  const itemIds = [...new Set(lines.map(l => String(l.itemId)))];
  const items = await db.select().from(apItems).where(and(eq(apItems.orgId, orgId), inArray(apItems.id, itemIds)));
  const byId = new Map(items.map(i => [i.id, i]));
  for (const l of lines) {
    const it = byId.get(String(l.itemId));
    if (!it) fail("One of the items was not found.");
    if (!kindOf(it!.productType).tracked) fail(`${it!.name} is not a stocked item, so it cannot be held as stock. Choose a stocked item.`);
  }

  // Checked before anything is written, so a bad promised date leaves no half-recorded receipt.
  const cards = lines.map(readJobCard);
  cards.forEach((c, i) => { const bad = jobCardError(c, input.receivedDate); if (bad) fail(`Lot ${i + 1}: ${bad}`); });

  const ref = input.clientRef?.trim() || null;
  const { passKey, alreadyReceived } = await assertGatePassFree(orgId, party!, ref);

  // Resolved before anything is written: a location that is not this org's fails here, leaving nothing behind.
  const locationId = await resolveLocationId(orgId, input.locationId ?? null, { label: "Receiving location" });
  const receiptNo = await nextDocNumber(orgId, "ClientReceipt");
  let receipt: { id: string };
  try {
    [receipt] = await db.insert(clientReceipts).values({
      orgId, receiptNo, partyId: party!.id, receivedDate: input.receivedDate!, clientRef: ref, gatePassKey: passKey,
      ...extras.header, locationId, note: input.note?.trim() || null, createdBy: actorId,
    } as any).returning({ id: clientReceipts.id });
  } catch (e: any) {
    // Two clerks entering the same gate pass at once: the unique index lets only one in.
    if (e?.code === "23505" || /client_receipts_gate_pass_unique/.test(String(e?.message))) fail(alreadyReceived());
    throw e;
  }

  const created: string[] = [];
  try {
    for (const l of lines) {
      const it = byId.get(String(l.itemId))!;
      const lotId = await commitReceipt(orgId, {
        itemId: it.id, qty: Number(l.qty), unitCost: 0, productType: it.productType,
        sourceType: "customer", ownerPartyId: party!.id,
        sourceLotNo: l.sourceLotNo == null ? null : String(l.sourceLotNo).trim() || null,
        packageCount: l.packageCount == null || l.packageCount === "" ? null : Number(l.packageCount),
        grossQty: l.grossQty == null || l.grossQty === "" ? null : Number(l.grossQty),
        altQty: l.altQty == null || l.altQty === "" ? null : Number(l.altQty),
        altUom: l.altUom ?? null, descriptor: l.descriptor ?? null,
        receivedDate: input.receivedDate!, refType: "ClientReceipt", refId: receipt.id, entryId: null,
        createdBy: actorId, note: `Received from ${party!.name}${ref ? ` · ${ref}` : ""}`, locationId,
      });
      created.push(lotId);
    }
    // `created` is in line order, so each card lands on its own lot.
    await insertCards(orgId, created.map((lotId, i) => ({ lotId, card: cards[i] })), actorId);
    for (let i = 0; i < created.length; i++) await insertRolls(orgId, created[i], rollLists[i] ?? []);
    await extras.afterLots?.(created, receipt.id);
  } catch (e) {
    console.error(`[customer-stock] receipt ${receiptNo} failed part-way; removing what it created`, e);
    // By the receipt id, so a lot whose placement or movement failed inside commitReceipt is removed too.
    await db.delete(inventoryMovements).where(and(eq(inventoryMovements.orgId, orgId), eq(inventoryMovements.refId, receipt.id)));
    await db.delete(inventoryLots).where(and(eq(inventoryLots.orgId, orgId), eq(inventoryLots.sourceId, receipt.id)));
    await db.delete(clientReceipts).where(eq(clientReceipts.id, receipt.id));
    for (const id of itemIds) await recalcItemCache(orgId, id);
    throw e;
  }

  const lots = await db.select({ id: inventoryLots.id, lotNo: inventoryLots.lotNo, sourceLotNo: inventoryLots.sourceLotNo, qty: inventoryLots.origQty })
    .from(inventoryLots).where(inArray(inventoryLots.id, created));
  return { id: receipt.id, receiptNo, partyName: party!.name, lots: lots.map(x => ({ ...x, qty: num(x.qty) })) };
}

/**
 * Void a receipt. Allowed only while every lot is exactly as received: nothing issued, re-lotted or
 * allocated. reverseInventoryByEntry enforces "not drawn down"; the other two are checked here.
 */
export async function voidClientReceipt(orgId: string, receiptId: string) {
  const [r] = await db.select().from(clientReceipts).where(and(eq(clientReceipts.id, receiptId), eq(clientReceipts.orgId, orgId))).limit(1);
  if (!r) fail("Receipt not found.");
  if (r!.status === "Void") fail("That receipt is already void.");
  if (r!.kind === "rework") fail("That is a rework return. Void it from Rework returns.");
  const lots = await db.select({ id: inventoryLots.id, lotNo: inventoryLots.lotNo }).from(inventoryLots)
    .where(and(eq(inventoryLots.orgId, orgId), eq(inventoryLots.sourceId, receiptId)));
  if (lots.length) {
    const ids = lots.map(l => l.id);
    const [linked] = await db.select({ id: lotRelots.id }).from(lotRelots)
      .where(and(eq(lotRelots.orgId, orgId), sql`(${lotRelots.fromLotId} in ${ids} or ${lotRelots.toLotId} in ${ids})`)).limit(1);
    if (linked) fail("Some of these goods were converted into other lots. Undo that first.");
    const [back] = await db.select({ id: reworkLines.id }).from(reworkLines).innerJoin(clientReceipts, eq(clientReceipts.id, reworkLines.receiptId))
      .where(and(eq(reworkLines.orgId, orgId), inArray(reworkLines.lotId, ids), eq(clientReceipts.status, "Posted"))).limit(1);
    if (back) fail("Some of these goods have been returned for rework. Void that rework return first.");
    const held = await allocatedByLot(orgId, ids, null);
    if (held.size) fail("Some of these goods are allocated to orders. Release them first.");
  }
  // Read before the lots go: their dye lot lines go with them.
  const dyeLotIds = lots.length ? (await db.select({ id: dyeLotLines.dyeLotId }).from(dyeLotLines)
    .where(and(eq(dyeLotLines.orgId, orgId), inArray(dyeLotLines.lotId, lots.map(l => l.id))))).map(x => x.id) : [];
  try { await reverseInventoryByEntry(orgId, receiptId); }
  catch (e: any) { fail(e?.message || "These goods have already been used, so the receipt cannot be voided."); }
  await db.update(clientReceipts).set({ status: "Void" }).where(eq(clientReceipts.id, receiptId));
  for (const id of new Set(dyeLotIds)) await dropUnusedDyeLot(orgId, id);
  return { id: receiptId };
}

/** Customer-owned lots (open by default), with item, owner and the figures a stock statement needs. */
export async function listOwnedStock(orgId: string, opts: { partyId?: string | null; includeEmpty?: boolean } = {}) {
  const rows = await db.select({
    id: inventoryLots.id, lotNo: inventoryLots.lotNo, sourceLotNo: inventoryLots.sourceLotNo, status: inventoryLots.status,
    itemId: inventoryLots.itemId, itemName: apItems.name, baseUom: apItems.baseUom,
    ownerPartyId: inventoryLots.ownerPartyId, ownerName: parties.name,
    received: inventoryLots.origQty, remaining: inventoryLots.remainingQty, receivedDate: inventoryLots.receivedDate,
    packageCount: inventoryLots.packageCount, sourceId: inventoryLots.sourceId, grossQty: inventoryLots.grossQty, altQty: inventoryLots.altQty, altUom: inventoryLots.altUom,
    descriptor: inventoryLots.descriptor, sourceType: inventoryLots.sourceType,
    expiryDate: inventoryLots.expiryDate, unitCost: inventoryLots.unitCost,
  }).from(inventoryLots)
    .innerJoin(apItems, eq(apItems.id, inventoryLots.itemId))
    .innerJoin(parties, eq(parties.id, inventoryLots.ownerPartyId))
    .where(and(eq(inventoryLots.orgId, orgId), sql`${inventoryLots.ownerPartyId} is not null`,
      opts.partyId ? eq(inventoryLots.ownerPartyId, opts.partyId) : sql`true`,
      opts.includeEmpty ? sql`true` : eq(inventoryLots.status, "Open")))
    .orderBy(parties.name, desc(inventoryLots.receivedDate)).limit(2000);
  const cards = await cardsByLot(orgId, rows.map(r => r.id));
  const rolls = await rollsByLot(orgId, rows.map(r => r.id));
  const received = await receivingByLot(orgId, rows.map(r => r.id));
  return rows.map(r => ({ ...r, received: num(r.received), remaining: num(r.remaining), unitCost: num(r.unitCost),
    grossQty: r.grossQty == null ? null : num(r.grossQty), altQty: r.altQty == null ? null : num(r.altQty),
    card: cards.get(r.id) ?? null,
    receiving: received.get(r.id) ?? null,
    rolls: rolls.has(r.id) ? { total: rolls.get(r.id)!.length, free: rolls.get(r.id)!.filter(x => x.free).length } : null }));
}

export async function listClientReceipts(orgId: string) {
  const rows = await db.select({
    id: clientReceipts.id, receiptNo: clientReceipts.receiptNo, receivedDate: clientReceipts.receivedDate,
    clientRef: clientReceipts.clientRef, photoName: clientReceipts.photoName, status: clientReceipts.status, partyId: clientReceipts.partyId, partyName: parties.name, note: clientReceipts.note,
  }).from(clientReceipts).innerJoin(parties, eq(parties.id, clientReceipts.partyId))
    .where(and(eq(clientReceipts.orgId, orgId), eq(clientReceipts.kind, "receipt"))).orderBy(desc(clientReceipts.receivedDate), desc(clientReceipts.createdAt)).limit(200);
  return rows;
}

export type RelotCommand = RelotInput & { lotId?: string | null; reason?: string | null };

/**
 * Re-lot: move quantity out of ONE lot into one or more NEW lots, keeping the link. Works on own stock
 * (a supplier's lot becomes our internal lots) and on customer-owned stock (the owner carries over).
 * Value is conserved: the new lots take the source's unit cost, so the books do not move and nothing posts.
 * FIFO age is kept (the new lots carry the source's received date), as are expiry, supplier and descriptors.
 */
export async function relotLot(orgId: string, input: RelotCommand, actorId: string | null) {
  const [lot] = await db.select().from(inventoryLots)
    .where(and(eq(inventoryLots.id, String(input.lotId)), eq(inventoryLots.orgId, orgId))).limit(1);
  if (!lot) fail("Lot not found.");
  if (lot!.status !== "Open") fail("That lot is empty.");
  await assertNotInDyeLot(orgId, [lot!.id], "Remove them from the dye lot before converting them.");
  await assertNoFreeRolls(orgId, [lot!.id]);
  // Held = allocated to orders + planned in machine loads (allocatedByLot answers both): neither may be converted out from under its user.
  const allocated = (await allocatedByLot(orgId, [lot!.id], null)).get(lot!.id) ?? 0;
  const why = relotError({ lotId: lot!.id, remaining: num(lot!.remainingQty), allocated, ownerPartyId: lot!.ownerPartyId }, input);
  if (why) fail(why);
  const [item] = await db.select().from(apItems).where(and(eq(apItems.id, lot!.itemId), eq(apItems.orgId, orgId))).limit(1);
  if (!item) fail("The lot's item was not found.");

  const targets = input.targets!;
  const total = roundQty(targets.reduce((s, t) => s + Number(t.qty), 0));
  const relotId = crypto.randomUUID();
  const relotNo = await nextDocNumber(orgId, "Relot");
  const unitCost = num(lot!.unitCost);   // 0 for a customer-owned lot, which is exactly right

  // Where the stock physically is, in the order it will be taken: the new lots land in the same places.
  const placements = (await placementsForLots(orgId, [lot!.id])).get(lot!.id) ?? [];
  const slices = reachableSlices(placements, roundQty(num(lot!.remainingQty) - allocated), null);
  const fallbackLoc = await ensureDefaultLocation(orgId);

  // Stock in Quarantine or with no recorded place cannot be converted: the new lots would be placed
  // somewhere it never was and the source's placements would no longer add up.
  const reachable = roundQty(slices.reduce((s, x) => s + x.qty, 0));
  if (reachable + QTY_EPSILON < total) fail(`Only ${reachable} of this lot can be converted: the rest is in quarantine or has no recorded location. Move or release it first.`);

  // A lot number someone typed must be free before anything changes.
  const typed = targets.map(t => t.lotNo?.trim()).filter((x): x is string => !!x);
  if (typed.length) {
    const [taken] = await db.select({ no: inventoryLots.lotNo }).from(inventoryLots)
      .where(and(eq(inventoryLots.orgId, orgId), inArray(inventoryLots.lotNo, typed))).limit(1);
    if (taken) fail(`Lot number ${taken.no} already exists. Choose another, or leave it blank to have one assigned.`);
  }

  // Claim the quantity FIRST, in one atomic statement that cannot go below zero, so two conversions of
  // the same lot can never both succeed (neon-http has no transactions to serialise them).
  const claimed = await db.update(inventoryLots).set({
    remainingQty: sql`${inventoryLots.remainingQty} - ${nQty(total)}`,
    status: sql`case when ${inventoryLots.remainingQty} - ${nQty(total)} <= 0 then 'Depleted' else 'Open' end`,
  }).where(and(eq(inventoryLots.id, lot!.id), eq(inventoryLots.orgId, orgId),
    sql`${inventoryLots.remainingQty} - ${nQty(total)} >= ${nQty(allocated)}`)).returning({ id: inventoryLots.id });
  if (!claimed.length) fail("That lot changed while you were converting it. Reload and try again; nothing was moved.");
  const giveBack = () => db.update(inventoryLots).set({
    remainingQty: sql`${inventoryLots.remainingQty} + ${nQty(total)}`, status: "Open",
  }).where(and(eq(inventoryLots.id, lot!.id), eq(inventoryLots.orgId, orgId)));

  const created: string[] = [];
  const plan: { newLotId: string; qty: number; takes: { locationId: string | null; qty: number }[] }[] = [];
  try {
    let si = 0;
    const left = slices.map(s => s.qty);
    for (const t of targets) {
      let need = roundQty(Number(t.qty));
      const takes: { locationId: string | null; qty: number }[] = [];
      while (need > QTY_EPSILON && si < slices.length) {
        const q = Math.min(left[si], need);
        if (q > QTY_EPSILON) { takes.push({ locationId: slices[si].locationId, qty: roundQty(q) }); left[si] = roundQty(left[si] - q); need = roundQty(need - q); }
        if (left[si] <= QTY_EPSILON) si++;
      }
      const firstLoc = takes[0]?.locationId ?? fallbackLoc;
      const newLotId = await commitReceipt(orgId, {
        itemId: item!.id, qty: Number(t.qty), unitCost, productType: item!.productType, sourceType: "relot",
        lotNo: t.lotNo?.trim() || null, skuId: lot!.skuId, supplierId: lot!.supplierId, supplierSkuId: lot!.supplierSkuId,
        expiryDate: lot!.expiryDate, supplierBatchNo: lot!.supplierBatchNo, productionDate: lot!.productionDate, bestBeforeDate: lot!.bestBeforeDate,
        ownerPartyId: lot!.ownerPartyId, sourceLotNo: lot!.sourceLotNo, descriptor: lot!.descriptor, altUom: lot!.altUom,
        receivedDate: input.date!, refType: "Relot", refId: relotId, entryId: null, createdBy: actorId,
        note: `From lot ${lot!.lotNo ?? ""}${input.reason ? ` · ${input.reason}` : ""}`, locationId: firstLoc,
      });
      created.push(newLotId);
      // commitReceipt put all of it at the first place; move the share that really came from other places.
      for (const tk of takes.slice(1)) {
        if (tk.locationId && tk.locationId !== firstLoc) { await takeQty(orgId, newLotId, firstLoc, tk.qty); await placeQty(orgId, newLotId, tk.locationId, tk.qty); }
      }
      plan.push({ newLotId, qty: roundQty(Number(t.qty)), takes });
    }
    await carryCards(orgId, [lot!.id], created, actorId);
    await carryReceiving(orgId, [lot!.id], created);
    // The new lots keep the source's age, so FIFO order is not disturbed by converting.
    await db.update(inventoryLots).set({ receivedDate: lot!.receivedDate }).where(and(eq(inventoryLots.orgId, orgId), inArray(inventoryLots.id, created)));
  } catch (e) {
    console.error(`[relot] ${relotNo} failed after claiming the quantity; removing the new lots and giving it back`, e);
    // By the document id, not only by what was recorded as created: a lot whose insert succeeded but whose
    // placement failed inside commitReceipt is not in `created`.
    await db.delete(inventoryMovements).where(and(eq(inventoryMovements.orgId, orgId), eq(inventoryMovements.refId, relotId)));
    await db.delete(inventoryLots).where(and(eq(inventoryLots.orgId, orgId), eq(inventoryLots.sourceId, relotId)));
    await giveBack();
    await recalcItemCache(orgId, item!.id);
    throw e;
  }

  // The quantity is already claimed from the source. Write the rest as few statements as possible so
  // the window in which the lots and movements could disagree is short.
  try {
    for (const p of plan) for (const tk of p.takes) if (tk.locationId) await takeQty(orgId, lot!.id, tk.locationId, tk.qty);
    const outs = plan.flatMap(p => p.takes.map(tk => ({
      orgId, itemId: item!.id, skuId: lot!.skuId, lotId: lot!.id, movementType: "relot_out",
      qty: nQty(-tk.qty), unitCost: n6(unitCost), totalCost: n4(-(tk.qty * unitCost)), fromLocationId: tk.locationId,
      refType: "Relot", refId: relotId, entryId: null, movementDate: input.date!, note: `To new lot${input.reason ? ` · ${input.reason}` : ""}`, createdBy: actorId,
    })));
    if (outs.length) await db.insert(inventoryMovements).values(outs as any);
    await db.insert(lotRelots).values(plan.map(p => ({
      orgId, relotId, relotNo, fromLotId: lot!.id, toLotId: p.newLotId, qty: nQty(p.qty),
      relotDate: input.date!, reason: input.reason?.trim().slice(0, 64) || null, createdBy: actorId,
    })) as any);
  } catch (e) {
    console.error(`[relot] ${relotNo} CLAIMED the source lot but could not finish recording it; check lot ${lot!.lotNo}`, e);
    throw e;
  }
  await recalcItemCache(orgId, item!.id);

  const news = await db.select({ id: inventoryLots.id, lotNo: inventoryLots.lotNo, qty: inventoryLots.origQty }).from(inventoryLots).where(inArray(inventoryLots.id, created));
  return { relotId, relotNo, fromLotNo: lot!.lotNo, lots: news.map(n => ({ ...n, qty: num(n.qty) })) };
}

/** The lots a lot came from and went to, for traceability. */
export async function lotLineage(orgId: string, lotId: string) {
  const [from, to] = await Promise.all([
    db.select({ relotNo: lotRelots.relotNo, date: lotRelots.relotDate, qty: lotRelots.qty, lotId: lotRelots.fromLotId, lotNo: inventoryLots.lotNo })
      .from(lotRelots).innerJoin(inventoryLots, eq(inventoryLots.id, lotRelots.fromLotId))
      .where(and(eq(lotRelots.orgId, orgId), eq(lotRelots.toLotId, lotId))),
    db.select({ relotNo: lotRelots.relotNo, date: lotRelots.relotDate, qty: lotRelots.qty, lotId: lotRelots.toLotId, lotNo: inventoryLots.lotNo })
      .from(lotRelots).innerJoin(inventoryLots, eq(inventoryLots.id, lotRelots.toLotId))
      .where(and(eq(lotRelots.orgId, orgId), eq(lotRelots.fromLotId, lotId))),
  ]);
  return { cameFrom: from.map(r => ({ ...r, qty: num(r.qty) })), wentTo: to.map(r => ({ ...r, qty: num(r.qty) })) };
}
