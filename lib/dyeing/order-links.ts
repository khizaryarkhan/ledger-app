/** What ties a customer order to the goods and dye lots it became. Kept apart so receiving, dye lots and orders can all use it. */

import { db } from "@/db";
import { and, eq, inArray, sql } from "drizzle-orm";
import { clientReceipts, colourApprovalFabrics, colourApprovals, dyeLotLines, dyeLots, dyeOrderColours, dyeOrderFabrics, dyeOrderLines, dyeOrders, lotReceiving } from "@/db/schema";
import { LedgerValidationError } from "@/lib/ledger";
import { dyeLotStarted } from "@/lib/dyeing/dye-lot-links";
import { dyeLotDip } from "@/lib/dyeing/orders";

export type OrderOfLot = { lotId: string; orderId: string; orderNo: string; customerRef: string | null; colourId: string; labDip: string | null };

/** The order each received lot came against. Lots received without one are not listed. */
export async function ordersOfLots(orgId: string, lotIds: string[]): Promise<Map<string, OrderOfLot>> {
  if (!lotIds.length) return new Map();
  const rows = await db.select({
    lotId: lotReceiving.lotId, orderId: dyeOrders.id, orderNo: dyeOrders.orderNo, customerRef: dyeOrders.customerRef,
    colourId: dyeOrderColours.id, labDip: dyeOrderColours.labDip,
  }).from(lotReceiving)
    .innerJoin(dyeOrderLines, eq(dyeOrderLines.id, lotReceiving.orderLineId))
    .innerJoin(dyeOrderColours, eq(dyeOrderColours.id, dyeOrderLines.colourId))
    .innerJoin(dyeOrders, eq(dyeOrders.id, dyeOrderLines.orderId))
    .where(and(eq(lotReceiving.orgId, orgId), eq(dyeOrders.orgId, orgId), inArray(lotReceiving.lotId, lotIds)));
  return new Map(rows.map(r => [r.lotId, r]));
}

/** Order lines goods may be received against, with what each one says. */
export async function orderLinesById(orgId: string, ids: string[]) {
  if (!ids.length) return new Map<string, { id: string; partyId: string; orderNo: string; status: string; shadeId: string; itemId: string; labDip: string | null }>();
  const rows = await db.select({
    id: dyeOrderLines.id, partyId: dyeOrders.partyId, orderNo: dyeOrders.orderNo, status: dyeOrders.status,
    shadeId: dyeOrderColours.shadeId, itemId: dyeOrderFabrics.itemId, labDip: dyeOrderColours.labDip,
  }).from(dyeOrderLines)
    .innerJoin(dyeOrders, eq(dyeOrders.id, dyeOrderLines.orderId))
    .innerJoin(dyeOrderColours, eq(dyeOrderColours.id, dyeOrderLines.colourId))
    .innerJoin(dyeOrderFabrics, eq(dyeOrderFabrics.id, dyeOrderLines.fabricId))
    .where(and(eq(dyeOrderLines.orgId, orgId), inArray(dyeOrderLines.id, ids)));
  return new Map(rows.map(r => [r.id, r]));
}

/** Kg received against each order line, from receipts that still stand. */
export async function receivedAgainst(orgId: string, orderLineIds: string[]): Promise<Map<string, number>> {
  if (!orderLineIds.length) return new Map();
  const rows = await db.select({ id: lotReceiving.orderLineId, kg: sql<string>`coalesce(sum(${lotReceiving.weightReceived}), 0)` }).from(lotReceiving)
    .innerJoin(clientReceipts, eq(clientReceipts.id, lotReceiving.receiptId))
    .where(and(eq(lotReceiving.orgId, orgId), inArray(lotReceiving.orderLineId, orderLineIds), eq(clientReceipts.status, "Posted")))
    .groupBy(lotReceiving.orderLineId);
  return new Map(rows.map(r => [r.id!, Number(r.kg)]));
}

/** Bring every dye lot holding goods of these order colours into line with ALL the orders behind it. Returns how many stopped waiting. */
export async function syncDyeLotDips(orgId: string, colourIds: string[], on: string): Promise<number> {
  if (!colourIds.length) return 0;
  const touched = await db.selectDistinct({ id: dyeLots.id, labDip: dyeLots.labDip }).from(dyeLots)
    .innerJoin(dyeLotLines, eq(dyeLotLines.dyeLotId, dyeLots.id))
    .innerJoin(lotReceiving, eq(lotReceiving.lotId, dyeLotLines.lotId))
    .innerJoin(dyeOrderLines, eq(dyeOrderLines.id, lotReceiving.orderLineId))
    .where(and(eq(dyeLots.orgId, orgId), inArray(dyeOrderLines.colourId, colourIds)));
  if (!touched.length) return 0;
  const lines = await db.select({ dyeLotId: dyeLotLines.dyeLotId, lotId: dyeLotLines.lotId }).from(dyeLotLines)
    .where(and(eq(dyeLotLines.orgId, orgId), inArray(dyeLotLines.dyeLotId, touched.map(t => t.id))));
  const orders = await ordersOfLots(orgId, lines.map(l => l.lotId));
  let released = 0;
  for (const t of touched) {
    const dips = lines.filter(l => l.dyeLotId === t.id && orders.has(l.lotId)).map(l => orders.get(l.lotId)!.labDip);
    const next = dyeLotDip(t.labDip, dips, await dyeLotStarted(orgId, t.id));
    if (next === undefined) continue;
    const answered = t.labDip === "pending";
    await db.update(dyeLots).set({ labDip: next, labDipApprovedOn: answered ? on : null }).where(and(eq(dyeLots.orgId, orgId), eq(dyeLots.id, t.id)));
    if (answered) released++;
  }
  return released;
}

/** A lab dip stated on a dye lot is stated for the orders its goods came from, and so for their other dye lots. */
export async function stateOrderLabDip(orgId: string, dyeLotId: string, labDip: string, on: string) {
  const lots = await db.select({ lotId: dyeLotLines.lotId }).from(dyeLotLines).where(and(eq(dyeLotLines.orgId, orgId), eq(dyeLotLines.dyeLotId, dyeLotId)));
  const colours = [...new Set([...(await ordersOfLots(orgId, lots.map(l => l.lotId))).values()].filter(o => o.labDip !== labDip).map(o => o.colourId))];
  if (!colours.length) return;
  await db.update(dyeOrderColours).set({ labDip, labDipApprovedOn: labDip === "approved" ? on : null })
    .where(and(eq(dyeOrderColours.orgId, orgId), inArray(dyeOrderColours.id, colours)));
  await syncDyeLotDips(orgId, colours, on);
}

/** What a new order colour's lab dip starts as: already approved when a live colour approval covers every fabric ordered in that shade. */
export async function standingApprovals(orgId: string, shadeIds: string[]) {
  const rows = shadeIds.length ? await db.select({ shadeId: colourApprovalFabrics.shadeId, itemId: colourApprovalFabrics.itemId, on: colourApprovals.approvedOn }).from(colourApprovalFabrics)
    .innerJoin(colourApprovals, eq(colourApprovals.id, colourApprovalFabrics.approvalId)).where(and(eq(colourApprovalFabrics.orgId, orgId), inArray(colourApprovalFabrics.shadeId, shadeIds))) : [];
  return (labDip: string | null, shadeId: string, items: string[]) => {
    const own = rows.filter(r => r.shadeId === shadeId && items.includes(r.itemId));
    const covered = labDip === "pending" && items.length > 0 && items.every(i => own.some(r => r.itemId === i));
    return covered ? { labDip: "approved", labDipApprovedOn: own.map(r => r.on).sort().pop()! } : { labDip, labDipApprovedOn: null };
  };
}

/** Lots merged into one can only be followed on an order when all of them came against the same line of it. */
export async function assertOneOrderLine(orgId: string, lotIds: string[]) {
  const rows = await db.select({ id: lotReceiving.orderLineId }).from(lotReceiving).where(and(eq(lotReceiving.orgId, orgId), inArray(lotReceiving.lotId, lotIds)));
  const named = new Set(rows.map(r => r.id).filter(Boolean));
  if (named.size && (named.size > 1 || rows.filter(r => r.id).length < new Set(lotIds).size)) {
    throw new LedgerValidationError("These lots came against different customer orders, or one came without an order. Merge only goods of the same order, colour and fabric.");
  }
}
