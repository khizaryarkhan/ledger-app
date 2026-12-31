/**
 * Customer orders, database half (rules are pure, in orders.ts). Nothing here moves stock or posts: progress is read from the goods
 * received against the order. An order is written in one db.batch, which Neon runs as a single transaction.
 */

import { randomUUID } from "node:crypto";
import { db } from "@/db";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import {
  apItems, clientReceipts, customerDeliveries, customerDeliveryLines, dyeLotLines, dyeLots, dyeOrderColours, dyeOrderFabrics, dyeOrderLines,
  dyeOrders, lotReceiving, parties, reworkLines, shades,
} from "@/db/schema";
import { LedgerValidationError } from "@/lib/ledger";
import { nextDocNumber } from "@/lib/accounting/numbering";
import { listShades, requireExporter } from "@/lib/dyeing/shades-server";
import { colourRef } from "@/lib/dyeing/shades";
import { cleanProcesses } from "@/lib/dyeing/receiving";
import { isCalendarDay } from "@/lib/dyeing/job-card";
import { LAB_DIPS, kg2 } from "@/lib/dyeing/dye-lot";
import { freeKgByLot } from "@/lib/dyeing/dye-lot-server";
import { receivedAgainst, standingApprovals, syncDyeLotDips } from "@/lib/dyeing/order-links";
import {
  cellKg, colourState, colourSteps, orderError, orderRefKey, orderTab, stillToCome, sumLines,
  type ColourState, type LineProgress, type OrderInput, type OrderNext, type OrderStatus, type OrderTab,
} from "@/lib/dyeing/orders";

const fail = (m: string): never => { throw new LedgerValidationError(m); };
const isUuid = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const num = (v: unknown) => Number(v ?? 0);
const orNull = (v: unknown) => (v == null ? null : Number(v));
const text = (v: unknown) => String(v ?? "").trim() || null;
const measure = (v: unknown) => (v === null || v === undefined || v === "" ? null : String(Number(v)));

// ── reading ──

export type OrderFabric = {
  id: string; itemId: string; itemName: string; styleNo: string | null; reqGsm: number | null; reqWidth: number | null; reqWidthForm: string | null;
  processes: string[] | null; finishes: string[] | null;
};
export type OrderLine = LineProgress & { id: string; fabricId: string; toCome: number };
export type OrderColour = {
  id: string; shadeId: string; shade: string; depth: string; colour: string | null; colourRef: string | null; labDip: string | null; labDipApprovedOn: string | null;
  /** The colour's own date, else the order's. */
  expectedDate: string | null; ownDate: string | null;
  lines: OrderLine[]; total: LineProgress; toCome: number; state: ColourState; steps: OrderNext[];
  dyeLots: { id: string; no: string }[];
};
export type CustomerOrder = {
  id: string; orderNo: string; customerRef: string | null; partyId: string; partyName: string; orderDate: string; expectedDate: string | null;
  note: string | null; status: OrderStatus; updatedAt: string; tab: OrderTab;
  fabrics: OrderFabric[]; colours: OrderColour[]; total: LineProgress; toCome: number;
  receipts: { id: string; receiptNo: string | null; gatePassNo: string | null; receivedDate: string; kg: number }[];
};

type Goods = { free: number; delivered: number; dyeLots: { id: string; no: string }[] };

/** Per order line: what is still free of it, what has gone back (less what came back again) and the dye lots it went into. */
async function goodsByLine(orgId: string, lineIds: string[]) {
  const lots = lineIds.length ? await db.select({
    lineId: lotReceiving.orderLineId, lotId: lotReceiving.lotId, kg: lotReceiving.weightReceived,
    receiptId: clientReceipts.id, receiptNo: clientReceipts.receiptNo, gatePassNo: clientReceipts.clientRef, receivedDate: clientReceipts.receivedDate,
  }).from(lotReceiving).innerJoin(clientReceipts, eq(clientReceipts.id, lotReceiving.receiptId))
    .where(and(eq(lotReceiving.orgId, orgId), inArray(lotReceiving.orderLineId, lineIds), eq(clientReceipts.status, "Posted"))) : [];
  const ids = lots.map(l => l.lotId);
  if (!ids.length) return { lots, by: new Map<string, Goods>() };
  const [free, sent, back, inLots] = await Promise.all([
    freeKgByLot(orgId, ids),
    db.select({ lotId: customerDeliveryLines.lotId, kg: sql<string>`sum(${customerDeliveryLines.releasedQty})` }).from(customerDeliveryLines)
      .innerJoin(customerDeliveries, eq(customerDeliveries.id, customerDeliveryLines.deliveryId))
      .where(and(eq(customerDeliveryLines.orgId, orgId), inArray(customerDeliveryLines.lotId, ids), eq(customerDeliveries.status, "Posted"))).groupBy(customerDeliveryLines.lotId),
    db.select({ lotId: reworkLines.lotId, kg: sql<string>`sum(${reworkLines.weightReceived})` }).from(reworkLines)
      .innerJoin(clientReceipts, eq(clientReceipts.id, reworkLines.receiptId))
      .where(and(eq(reworkLines.orgId, orgId), inArray(reworkLines.lotId, ids), eq(clientReceipts.status, "Posted"))).groupBy(reworkLines.lotId),
    db.select({ lotId: dyeLotLines.lotId, id: dyeLots.id, no: dyeLots.dyeLotNo }).from(dyeLotLines).innerJoin(dyeLots, eq(dyeLots.id, dyeLotLines.dyeLotId))
      .where(and(eq(dyeLotLines.orgId, orgId), inArray(dyeLotLines.lotId, ids))),
  ]);
  const by = new Map<string, Goods>();
  for (const l of lots) {
    const g = by.get(l.lineId!) ?? { free: 0, delivered: 0, dyeLots: [] };
    by.set(l.lineId!, {
      free: g.free + (free.get(l.lotId) ?? 0),
      delivered: g.delivered + num(sent.find(s => s.lotId === l.lotId)?.kg) - num(back.find(b => b.lotId === l.lotId)?.kg),
      dyeLots: [...g.dyeLots, ...inLots.filter(d => d.lotId === l.lotId).map(d => ({ id: d.id, no: d.no }))],
    });
  }
  return { lots, by };
}

async function read(orgId: string, where: { id?: string; openOnly?: boolean; partyId?: string }): Promise<CustomerOrder[]> {
  const heads = await db.select({ o: dyeOrders, partyName: parties.name }).from(dyeOrders).innerJoin(parties, eq(parties.id, dyeOrders.partyId))
    .where(and(eq(dyeOrders.orgId, orgId), where.id ? eq(dyeOrders.id, where.id) : undefined, where.openOnly ? eq(dyeOrders.status, "Open") : undefined, where.partyId ? eq(dyeOrders.partyId, where.partyId) : undefined))
    .orderBy(desc(dyeOrders.createdAt)).limit(1000);
  const ids = heads.map(h => h.o.id);
  if (!ids.length) return [];
  const [fabrics, colours, lines] = await Promise.all([
    db.select({ f: dyeOrderFabrics, itemName: apItems.name }).from(dyeOrderFabrics).innerJoin(apItems, eq(apItems.id, dyeOrderFabrics.itemId))
      .where(and(eq(dyeOrderFabrics.orgId, orgId), inArray(dyeOrderFabrics.orderId, ids))).orderBy(asc(dyeOrderFabrics.sortOrder)),
    db.select({ c: dyeOrderColours, s: shades }).from(dyeOrderColours).innerJoin(shades, eq(shades.id, dyeOrderColours.shadeId))
      .where(and(eq(dyeOrderColours.orgId, orgId), inArray(dyeOrderColours.orderId, ids))).orderBy(asc(dyeOrderColours.sortOrder)),
    db.select().from(dyeOrderLines).where(and(eq(dyeOrderLines.orgId, orgId), inArray(dyeOrderLines.orderId, ids))),
  ]);
  const { lots, by } = await goodsByLine(orgId, lines.map(l => l.id));

  return heads.map(({ o, partyName }) => {
    const status = o.status as OrderStatus;
    const cols = colours.filter(x => x.c.orderId === o.id).map(({ c, s }): OrderColour => {
      const own = lines.filter(l => l.colourId === c.id).map((l): OrderLine => {
        const g = by.get(l.id), received = kg2(lots.filter(x => x.lineId === l.id).reduce((t, x) => t + num(x.kg), 0));
        const p = { ordered: num(l.kg), received, inLots: kg2(Math.max(0, received - (g?.free ?? 0))), delivered: kg2(Math.max(0, g?.delivered ?? 0)) };
        return { ...p, id: l.id, fabricId: l.fabricId, toCome: stillToCome(p, status) };
      });
      const dyed = new Map(own.flatMap(l => by.get(l.id)?.dyeLots ?? []).map(d => [d.id, d]));
      return {
        id: c.id, shadeId: c.shadeId, shade: s.name, depth: s.depth, colour: s.colour, colourRef: colourRef(s), labDip: c.labDip, labDipApprovedOn: c.labDipApprovedOn,
        expectedDate: c.expectedDate ?? o.expectedDate, ownDate: c.expectedDate, lines: own, total: sumLines(own), toCome: kg2(own.reduce((t, l) => t + l.toCome, 0)),
        state: colourState(own, status), steps: colourSteps({ lines: own, labDip: c.labDip }, status), dyeLots: [...dyed.values()],
      };
    });
    const mine = new Set(cols.flatMap(c => c.lines.map(l => l.id)));
    const receipts = new Map<string, CustomerOrder["receipts"][number]>();
    for (const l of lots) if (mine.has(l.lineId!)) {
      const r = receipts.get(l.receiptId);
      receipts.set(l.receiptId, { id: l.receiptId, receiptNo: l.receiptNo, gatePassNo: l.gatePassNo, receivedDate: l.receivedDate, kg: kg2((r?.kg ?? 0) + num(l.kg)) });
    }
    return {
      id: o.id, orderNo: o.orderNo, customerRef: o.customerRef, partyId: o.partyId, partyName, orderDate: o.orderDate, expectedDate: o.expectedDate,
      note: o.note, status, updatedAt: o.updatedAt.toISOString(), tab: orderTab(status, cols.map(c => c.state)),
      fabrics: fabrics.filter(x => x.f.orderId === o.id).map(({ f, itemName }) => ({
        id: f.id, itemId: f.itemId, itemName, styleNo: f.styleNo, reqGsm: orNull(f.reqGsm), reqWidth: orNull(f.reqWidth), reqWidthForm: f.reqWidthForm,
        processes: f.processes, finishes: f.finishes,
      })),
      colours: cols, total: sumLines(cols.map(c => c.total)), toCome: kg2(cols.reduce((t, c) => t + c.toCome, 0)),
      receipts: [...receipts.values()].sort((a, b) => a.receivedDate.localeCompare(b.receivedDate)),
    };
  });
}

export const listOrders = (orgId: string) => read(orgId, {});
export const customerOrders = (orgId: string, partyId: string) => read(orgId, { partyId });

export async function orderDetail(orgId: string, id: string): Promise<CustomerOrder> {
  if (!isUuid(id)) fail("Order not found.");
  const [order] = await read(orgId, { id });
  return order ?? fail("Order not found.");
}

/** Colours of open orders whose fabric has not all arrived: the first column of the Job Board. */
export type AwaitedColour = {
  id: string; orderId: string; orderNo: string; customerRef: string | null; partyId: string; partyName: string; shadeId: string; shade: string; depth: string; colour: string | null; colourRef: string | null;
  expectedDate: string | null; toCome: number; ordered: number; received: number; fabrics: string[]; labDip: string | null;
};
export async function awaitedColours(orgId: string): Promise<AwaitedColour[]> {
  return (await read(orgId, { openOnly: true })).flatMap(o => o.colours.filter(c => c.toCome > 0).map(c => ({
    id: c.id, orderId: o.id, orderNo: o.orderNo, customerRef: o.customerRef, partyId: o.partyId, partyName: o.partyName, shadeId: c.shadeId, shade: c.shade, depth: c.depth, colour: c.colour, colourRef: c.colourRef,
    expectedDate: c.expectedDate, toCome: c.toCome, ordered: c.total.ordered, received: c.total.received, labDip: c.labDip,
    fabrics: c.lines.filter(l => l.toCome > 0).map(l => o.fabrics.find(f => f.id === l.fabricId)?.itemName ?? ""),
  }))).sort((a, b) => (a.expectedDate ?? "9999").localeCompare(b.expectedDate ?? "9999"));
}

/** Lines of one customer's open orders, for the receiving form. A line already received in full stays: extra goods still belong to it. */
export type OpenOrderLine = {
  id: string; orderId: string; orderNo: string; customerRef: string | null; colourId: string; shadeId: string; shade: string; itemId: string; itemName: string;
  styleNo: string | null; reqGsm: number | null; reqWidth: number | null; reqWidthForm: string | null; processes: string[] | null; finishes: string[] | null;
  expectedDate: string | null; ordered: number; received: number; toCome: number;
};
export async function openOrderLines(orgId: string, partyId: string): Promise<OpenOrderLine[]> {
  const rows = await db.select({ l: dyeOrderLines, o: dyeOrders, c: dyeOrderColours, f: dyeOrderFabrics, shade: shades.name, itemName: apItems.name }).from(dyeOrderLines)
    .innerJoin(dyeOrders, eq(dyeOrders.id, dyeOrderLines.orderId)).innerJoin(dyeOrderColours, eq(dyeOrderColours.id, dyeOrderLines.colourId))
    .innerJoin(dyeOrderFabrics, eq(dyeOrderFabrics.id, dyeOrderLines.fabricId)).innerJoin(shades, eq(shades.id, dyeOrderColours.shadeId))
    .innerJoin(apItems, eq(apItems.id, dyeOrderFabrics.itemId))
    .where(and(eq(dyeOrderLines.orgId, orgId), eq(dyeOrders.partyId, partyId), eq(dyeOrders.status, "Open")))
    .orderBy(desc(dyeOrders.createdAt), asc(dyeOrderColours.sortOrder), asc(dyeOrderFabrics.sortOrder)).limit(2000);
  const got = await receivedAgainst(orgId, rows.map(r => r.l.id));
  return rows.map(({ l, o, c, f, shade, itemName }) => {
    const ordered = num(l.kg), received = kg2(got.get(l.id) ?? 0);
    return {
      id: l.id, orderId: o.id, orderNo: o.orderNo, customerRef: o.customerRef, colourId: c.id, shadeId: c.shadeId, shade, itemId: f.itemId, itemName,
      styleNo: f.styleNo, reqGsm: orNull(f.reqGsm), reqWidth: orNull(f.reqWidth), reqWidthForm: f.reqWidthForm, processes: f.processes, finishes: f.finishes,
      expectedDate: c.expectedDate ?? o.expectedDate, ordered, received, toCome: stillToCome({ ordered, received, inLots: 0, delivered: 0 }, "Open"),
    };
  });
}

// ── writing ──

const REF_TAKEN = (ref: string | null) => `This customer already has an order numbered ${ref ?? ""}. Open that one, or check the number.`;
const isTaken = (e: unknown) => {
  const x = e as { code?: string; message?: string } | null;
  return x?.code === "23505" && /dye_orders_ref_unique/.test(String(x?.message)) || /dye_orders_ref_unique/.test(String(x?.message));
};

/** Everything named must be this organisation's and this customer's. */
async function checkOrder(orgId: string, input: OrderInput) {
  const why = orderError(input);
  if (why) fail(why);
  const partyId = await requireExporter(orgId, input.partyId);
  const itemIds = [...new Set(input.fabrics!.map(f => String(f.itemId)))];
  if (itemIds.some(i => !isUuid(i))) fail("One of the materials was not found.");
  const items = new Map((await db.select().from(apItems).where(and(eq(apItems.orgId, orgId), inArray(apItems.id, itemIds)))).map(i => [i.id, i]));
  input.fabrics!.forEach((f, i) => {
    const item = items.get(String(f.itemId));
    if (!item?.customerMaterial) fail(`Fabric ${i + 1}: choose it from Fabrics & Trims.`);
    if (String(item!.baseUom ?? "").toLowerCase() !== "kg") fail(`Fabric ${i + 1}: ${item!.name} is not kept in kg.`);
  });
  const known = new Set((await listShades(orgId, partyId)).map(s => s.id));
  input.colours!.forEach((c, i) => { if (!known.has(String(c.shadeId))) fail(`Colour ${i + 1}: that colour does not belong to this customer.`); });
  return { partyId };
}

const headOf = (input: OrderInput, partyId: string) => ({
  partyId, customerRef: text(input.customerRef), refKey: orderRefKey(input.customerRef), orderDate: input.orderDate!, expectedDate: text(input.expectedDate), note: text(input.note),
});
const fabricOf = (f: NonNullable<OrderInput["fabrics"]>[number], sortOrder: number) => ({
  itemId: String(f.itemId), styleNo: text(f.styleNo), reqGsm: measure(f.reqGsm), reqWidth: measure(f.reqWidth),
  reqWidthForm: measure(f.reqWidth) ? f.reqWidthForm || "open" : null, processes: cleanProcesses(f.processes), finishes: f.finishes?.length ? [...new Set(f.finishes)] : null, sortOrder,
});

/** The fabrics a colour of the form is really ordered on. */
const itemsIn = (input: OrderInput, c: NonNullable<OrderInput["colours"]>[number]) => input.fabrics!.filter((_, i) => cellKg(c.kg?.[i]) > 0).map(f => String(f.itemId));

export async function createOrder(orgId: string, input: OrderInput, actorId: string | null) {
  const { partyId } = await checkOrder(orgId, input);
  const orderNo = await nextDocNumber(orgId, "CustomerOrder");
  const orderId = randomUUID();
  const fabrics = input.fabrics!.map((f, i) => ({ id: randomUUID(), orgId, orderId, ...fabricOf(f, i) }));
  const dipOf = await standingApprovals(orgId, input.colours!.map(c => String(c.shadeId)));
  const colours = input.colours!.map((c, i) => ({ id: randomUUID(), orgId, orderId, shadeId: String(c.shadeId), ...dipOf(text(c.labDip), String(c.shadeId), itemsIn(input, c)), expectedDate: text(c.expectedDate), sortOrder: i }));
  const lines = input.colours!.flatMap((c, ci) => fabrics.flatMap((f, fi) => {
    const kg = cellKg(c.kg?.[fi]);
    return kg > 0 ? [{ orgId, orderId, colourId: colours[ci].id, fabricId: f.id, kg: kg.toFixed(6) }] : [];
  }));
  try {
    await db.batch([
      db.insert(dyeOrders).values({ id: orderId, orgId, orderNo, ...headOf(input, partyId), createdBy: actorId }),
      db.insert(dyeOrderFabrics).values(fabrics), db.insert(dyeOrderColours).values(colours), db.insert(dyeOrderLines).values(lines),
    ]);
  } catch (e) {
    if (isTaken(e)) fail(REF_TAKEN(text(input.customerRef)));
    throw e;
  }
  return { id: orderId, orderNo };
}

/** Change an order. What fabric has already come against keeps its material and shade; its kg may still change. */
export async function updateOrder(orgId: string, id: string, input: OrderInput) {
  const was = await orderDetail(orgId, id);
  if (was.status === "Cancelled") fail("This order is cancelled. Reopen it first.");
  const { partyId } = await checkOrder(orgId, input);
  if (partyId !== was.partyId && was.total.received > 0) fail("Fabric has arrived against this order, so its customer is fixed.");
  const fabricIds = input.fabrics!.map(f => (f.id && was.fabrics.some(x => x.id === f.id) ? f.id : null));
  const colourIds = input.colours!.map(c => (c.id && was.colours.some(x => x.id === c.id) ? c.id : null));
  if (new Set(fabricIds.filter(Boolean)).size !== fabricIds.filter(Boolean).length || new Set(colourIds.filter(Boolean)).size !== colourIds.filter(Boolean).length) fail("A row is listed twice.");

  for (const c of was.colours) for (const l of c.lines) {
    if (!(l.received > 0)) continue;
    const ci = colourIds.indexOf(c.id), fi = fabricIds.indexOf(l.fabricId), fabric = was.fabrics.find(f => f.id === l.fabricId)!;
    const name = `${c.shade}, ${fabric.itemName}`;
    if (ci < 0 || fi < 0 || !(cellKg(input.colours![ci].kg?.[fi]) > 0)) fail(`${name}: ${l.received} kg has arrived, so it cannot be taken off the order.`);
    if (input.colours![ci].shadeId !== c.shadeId) fail(`${name}: fabric has arrived, so its colour is fixed.`);
    if (input.fabrics![fi].itemId !== fabric.itemId) fail(`${name}: fabric has arrived, so its material is fixed.`);
  }

  // Another material or shade is another fabric or colour: the old row goes and a new one comes, so an approved lab dip is not kept
  // for a new colour, and goods arriving at this moment stop the change (foreign key).
  fabricIds.forEach((x, i) => { if (x && was.fabrics.find(f => f.id === x)!.itemId !== input.fabrics![i].itemId) fabricIds[i] = null; });
  const reshaded = colourIds.map((x, i) => !!x && was.colours.find(c => c.id === x)!.shadeId !== input.colours![i].shadeId);
  reshaded.forEach((yes, i) => { if (yes) colourIds[i] = null; });

  // Claim the version the form was opened on; whoever saves second is told instead of overwriting.
  const opened = new Date(String(input.updatedAt ?? ""));
  if (Number.isNaN(opened.getTime())) fail("Open the order again before changing it.");
  const mine = and(eq(dyeOrders.orgId, orgId), eq(dyeOrders.id, id));
  const [claimed] = await db.update(dyeOrders).set({ updatedAt: new Date() })
    .where(and(mine, sql`date_trunc('milliseconds', ${dyeOrders.updatedAt}) = ${opened.toISOString().replace("T", " ").replace("Z", "")}::timestamp`)).returning({ id: dyeOrders.id });
  if (!claimed) fail("Someone else changed this order while you had it open. Close it and open it again.");

  const fabricFor = fabricIds.map(x => x ?? randomUUID()), colourFor = colourIds.map(x => x ?? randomUUID());
  const goneFabrics = was.fabrics.filter(f => !fabricIds.includes(f.id)).map(f => f.id), goneColours = was.colours.filter(c => !colourIds.includes(c.id)).map(c => c.id);
  const cells = input.colours!.flatMap((c, ci) => input.fabrics!.map((_, fi) => ({ colourId: colourFor[ci], fabricId: fabricFor[fi], kg: cellKg(c.kg?.[fi]) })));
  const old = was.colours.flatMap(c => c.lines.map(l => ({ id: l.id, colourId: c.id, fabricId: l.fabricId })));
  const goneLines = old.filter(l => !cells.some(x => x.colourId === l.colourId && x.fabricId === l.fabricId && x.kg > 0)).map(l => l.id);

  const dipOf = await standingApprovals(orgId, input.colours!.map(c => String(c.shadeId)));
  // In one transaction. A line someone has just received against cannot be deleted (foreign key), and then nothing is saved.
  const steps: any[] = [db.update(dyeOrders).set(headOf(input, partyId)).where(mine)];
  if (goneLines.length) steps.push(db.delete(dyeOrderLines).where(and(eq(dyeOrderLines.orgId, orgId), inArray(dyeOrderLines.id, goneLines))));
  if (goneColours.length) steps.push(db.delete(dyeOrderColours).where(and(eq(dyeOrderColours.orgId, orgId), inArray(dyeOrderColours.id, goneColours))));
  if (goneFabrics.length) steps.push(db.delete(dyeOrderFabrics).where(and(eq(dyeOrderFabrics.orgId, orgId), inArray(dyeOrderFabrics.id, goneFabrics))));
  input.fabrics!.forEach((f, i) => steps.push(fabricIds[i]
    ? db.update(dyeOrderFabrics).set(fabricOf(f, i)).where(and(eq(dyeOrderFabrics.orgId, orgId), eq(dyeOrderFabrics.id, fabricFor[i])))
    : db.insert(dyeOrderFabrics).values({ id: fabricFor[i], orgId, orderId: id, ...fabricOf(f, i) })));
  input.colours!.forEach((c, i) => {
    // The lab dip is answered on the order page (setLabDip), which also tells the dye lots: this form only sets it on a new colour.
    const v = { shadeId: String(c.shadeId), expectedDate: text(c.expectedDate), sortOrder: i };
    steps.push(colourIds[i]
      ? db.update(dyeOrderColours).set(v).where(and(eq(dyeOrderColours.orgId, orgId), eq(dyeOrderColours.id, colourFor[i])))
      : db.insert(dyeOrderColours).values({ id: colourFor[i], orgId, orderId: id, ...v, ...dipOf(reshaded[i] ? "pending" : text(c.labDip), v.shadeId, itemsIn(input, c)) }));
  });
  for (const x of cells) if (x.kg > 0) steps.push(db.insert(dyeOrderLines).values({ orgId, orderId: id, colourId: x.colourId, fabricId: x.fabricId, kg: x.kg.toFixed(6) })
    .onConflictDoUpdate({ target: [dyeOrderLines.colourId, dyeOrderLines.fabricId], set: { kg: x.kg.toFixed(6) } }));
  try { await db.batch(steps as any); }
  catch (e: any) {
    // Nothing was saved, so the form that is open stays the current version.
    await db.update(dyeOrders).set({ updatedAt: opened }).where(mine).catch(x => console.error("[orders] could not give the version back", id, x));
    if (isTaken(e)) fail(REF_TAKEN(text(input.customerRef)));
    if (e?.code === "23503") fail("Fabric arrived against this order while you were changing it. Nothing was saved; open it again.");
    throw e;
  }
  return { id };
}

/** Closed = no more fabric is coming. Cancelled = it will not be done, so nothing may have arrived. Open brings either back. */
export async function setOrderStatus(orgId: string, id: string, status: unknown) {
  if (status !== "Open" && status !== "Closed" && status !== "Cancelled") fail("Unknown order status.");
  const was = await orderDetail(orgId, id);
  if (was.status === status) return { id };
  if (status === "Cancelled" && was.total.received > 0) fail("Fabric has arrived against this order, so it cannot be cancelled. Close it instead: nothing more will be expected.");
  if (status === "Closed" && was.status === "Cancelled") fail("This order is cancelled. Reopen it first.");
  // Nothing may arrive between the check and the write.
  const none = status === "Cancelled" ? sql`not exists (select 1 from lot_receiving r join dye_order_lines l on l.id = r.order_line_id where l.order_id = ${id})` : undefined;
  try {
    const [row] = await db.update(dyeOrders).set({ status: status as string, updatedAt: new Date() }).where(and(eq(dyeOrders.orgId, orgId), eq(dyeOrders.id, id), none)).returning({ id: dyeOrders.id });
    if (!row) fail("Fabric has just arrived against this order, so it was not cancelled.");
  } catch (e) {
    if (isTaken(e)) fail(REF_TAKEN(was.customerRef));
    throw e;
  }
  return { id };
}

/** One lab dip per colour. The dye lots already made from it follow, unless dyeing has started or another order in the lot still waits. */
export async function setLabDip(orgId: string, id: string, colourId: unknown, labDip: unknown, today: unknown) {
  if (!isUuid(id) || !isUuid(colourId)) fail("That colour was not found.");
  const dip = text(labDip);
  if (dip && !(LAB_DIPS as readonly string[]).includes(dip)) fail("Choose the lab dip from the list.");
  const mine = and(eq(dyeOrderColours.orgId, orgId), eq(dyeOrderColours.orderId, id), eq(dyeOrderColours.id, colourId as string));
  const [was] = await db.select({ labDip: dyeOrderColours.labDip }).from(dyeOrderColours).where(mine).limit(1);
  if (!was) fail("That colour was not found.");
  const day = isCalendarDay(today) ? today : new Date().toISOString().slice(0, 10);
  const on = dip === "approved" ? day : null;
  await db.update(dyeOrderColours).set({ labDip: dip, labDipApprovedOn: on }).where(mine);
  const dyeLotsReleased = was!.labDip === dip ? 0 : await syncDyeLotDips(orgId, [colourId as string], day);
  return { id, dyeLotsReleased };
}
