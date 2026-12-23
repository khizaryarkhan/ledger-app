/**
 * What a delivery challan says about each (finished batch, source lot) share: its grey weight, how much has gone, and
 * the references printed beside it. Read-only. The exporter's wastage basis picks gate pass or received weight.
 */

import { db } from "@/db";
import { and, eq, inArray } from "drizzle-orm";
import {
  apItems, clientReceipts, customerDeliveries, customerDeliveryLines, dyeLotLines, dyeLots, exporterReceivingSettings,
  inventoryLots, lotReceiving, processBatches, processBatchLots, reworkLines, shades,
} from "@/db/schema";
import { apportion } from "@/lib/dyeing/loss";
import { colourRef } from "@/lib/dyeing/shades";
import { kg2, type ChallanLine } from "@/lib/dyeing/challan";

const num = (v: unknown) => Number(v ?? 0);

export type ShareInfo = Omit<ChallanLine, "rolls" | "grey"> & {
  greyTotal: number | null; effectiveOut: number; deliveredBefore: number; greyBefore: number; rollsLeft: number | null;
};

export async function shareInfo(orgId: string, partyId: string, pairs: { batchId: string; lotId: string }[]): Promise<Map<string, ShareInfo>> {
  const out = new Map<string, ShareInfo>();
  if (!pairs.length) return out;
  const lotIds = [...new Set(pairs.map(p => p.lotId))];

  // Every batch that has touched these lots: the originals of re-runs are needed for their grey weight.
  const shares = await db.select({ s: processBatchLots, b: processBatches }).from(processBatchLots)
    .innerJoin(processBatches, eq(processBatches.id, processBatchLots.batchId))
    .where(and(eq(processBatchLots.orgId, orgId), inArray(processBatchLots.lotId, lotIds)));
  const batchIds = [...new Set(shares.map(x => x.b.id))];
  const dyeLotIds = [...new Set(shares.map(x => x.b.dyeLotId).filter(Boolean))] as string[];

  const [all, lots, received, taken, gone, settings, lotRows] = await Promise.all([
    batchIds.length ? db.select().from(processBatchLots).where(and(eq(processBatchLots.orgId, orgId), inArray(processBatchLots.batchId, batchIds))) : Promise.resolve([]),
    db.select({ id: inventoryLots.id, lotNo: inventoryLots.lotNo, sourceLotNo: inventoryLots.sourceLotNo, itemName: apItems.name, uom: apItems.baseUom }).from(inventoryLots)
      .innerJoin(apItems, eq(apItems.id, inventoryLots.itemId)).where(and(eq(inventoryLots.orgId, orgId), inArray(inventoryLots.id, lotIds))),
    db.select({ r: lotReceiving, gatePassNo: clientReceipts.clientRef, shade: shades }).from(lotReceiving)
      .leftJoin(clientReceipts, eq(clientReceipts.id, lotReceiving.receiptId)).leftJoin(shades, eq(shades.id, lotReceiving.shadeId))
      .where(and(eq(lotReceiving.orgId, orgId), inArray(lotReceiving.lotId, lotIds))),
    dyeLotIds.length ? db.select().from(dyeLotLines).where(and(eq(dyeLotLines.orgId, orgId), inArray(dyeLotLines.dyeLotId, dyeLotIds))) : Promise.resolve([]),
    db.select({ batchId: customerDeliveryLines.batchId, lotId: customerDeliveryLines.lotId, qty: customerDeliveryLines.qtyOut, challan: customerDeliveryLines.challan })
      .from(customerDeliveryLines).innerJoin(customerDeliveries, eq(customerDeliveries.id, customerDeliveryLines.deliveryId))
      .where(and(eq(customerDeliveryLines.orgId, orgId), inArray(customerDeliveryLines.lotId, lotIds), eq(customerDeliveries.status, "Posted"))),
    db.select().from(exporterReceivingSettings).where(and(eq(exporterReceivingSettings.orgId, orgId), eq(exporterReceivingSettings.partyId, partyId))).limit(1),
    dyeLotIds.length ? db.select({ d: dyeLots, shade: shades }).from(dyeLots).innerJoin(shades, eq(shades.id, dyeLots.shadeId))
      .where(and(eq(dyeLots.orgId, orgId), inArray(dyeLots.id, dyeLotIds))) : Promise.resolve([]),
  ]);
  // Returned goods came in on their own gate pass, not the one the lot first arrived on.
  const reworkIds = [...new Set(shares.map(x => x.b.reworkLineId).filter(Boolean))] as string[];
  const returns = reworkIds.length ? await db.select({ id: reworkLines.id, gatePassNo: clientReceipts.clientRef }).from(reworkLines)
    .innerJoin(clientReceipts, eq(clientReceipts.id, reworkLines.receiptId)).where(and(eq(reworkLines.orgId, orgId), inArray(reworkLines.id, reworkIds))) : [];
  const gateBasis = settings[0]?.wastageBasis === "gate";
  const batchOf = new Map(shares.map(x => [x.b.id, x.b]));

  /** A batch's finished kg for one lot, apportioned as delivery does it. */
  const outShare = (batchId: string, lotId: string) => {
    const b = batchOf.get(batchId);
    if (!b) return 0;
    const src = all.filter(a => a.batchId === batchId).map(a => ({ lotId: a.lotId, qty: num(a.qty), outQty: a.outQty == null ? null : num(a.outQty) }));
    return apportion(num(b.actualInQty), num(b.actualOutQty), src).find(p => p.lotId === lotId)?.outQty ?? 0;
  };
  const inShare = (batchId: string, lotId: string) => num(all.find(a => a.batchId === batchId && a.lotId === lotId)?.qty);
  const rerunsOf = (batchId: string, lotId: string) => shares.filter(x => x.b.rerunOfId === batchId && !x.b.fromReturn && x.b.status !== "Cancelled" && x.s.lotId === lotId)
    .reduce((s, x) => s + num(x.s.qty), 0);

  /** The grey weight behind a batch's share of a lot, before any of it went to a re-run. */
  function greyOf(batchId: string, lotId: string, depth = 0): number | null {
    const b = batchOf.get(batchId);
    if (!b) return null;
    const input = inShare(batchId, lotId);
    if (b.rerunOfId && !b.fromReturn && depth < 10) {
      const parent = greyOf(b.rerunOfId, lotId, depth + 1), parentOut = outShare(b.rerunOfId, lotId);
      return parent == null || !(parentOut > 0) ? null : (parent * input) / parentOut;
    }
    if (b.reworkLineId) return input;   // returned goods: what came back is what is weighed against
    if (!gateBasis) return input;
    const line = taken.find(t => t.dyeLotId === b.dyeLotId && t.lotId === lotId);
    if (line?.gateKg != null && num(line.kg) > 0) return (num(line.gateKg) * input) / num(line.kg);
    const r = received.find(x => x.r.lotId === lotId)?.r;
    return r?.weightGate != null && num(r.weightReceived) > 0 ? (num(r.weightGate) * input) / num(r.weightReceived) : input;
  }

  for (const p of pairs) {
    const b = batchOf.get(p.batchId);
    const lot = lots.find(l => l.id === p.lotId);
    // A challan is in kg. Goods counted in another unit stay on the plain delivery note.
    if (!b || !lot || String(lot.uom ?? "").toLowerCase() !== "kg") continue;
    const rec = received.find(x => x.r.lotId === p.lotId);
    const dye = lotRows.find(x => x.d.id === b.dyeLotId);
    const shade = dye?.shade ?? rec?.shade ?? null;
    const out0 = outShare(p.batchId, p.lotId), rerun = Math.min(rerunsOf(p.batchId, p.lotId), out0);
    const grey = greyOf(p.batchId, p.lotId);
    const before = gone.filter(g => g.batchId === p.batchId && g.lotId === p.lotId);
    const delivered = before.reduce((s, g) => s + num(g.qty), 0);
    const effective = kg2(out0 - rerun);
    const greyTotal = grey == null || !(out0 > 0) ? null : kg2((grey * effective) / out0);
    const share = all.find(a => a.batchId === p.batchId && a.lotId === p.lotId);
    const rolls = share?.outRolls ?? share?.rolls ?? null;
    const sentRolls = before.reduce((s, g) => s + ((g.challan as ChallanLine | null)?.rolls ?? 0), 0);
    out.set(`${p.batchId}|${p.lotId}`, {
      dyeLotNo: dye?.d.dyeLotNo ?? null, pdoNo: rec?.r.pdoNo ?? null, styleNo: rec?.r.styleNo ?? null, exporterRef: rec?.r.exporterRef ?? null,
      exporterLotNo: lot.sourceLotNo, gatePassNo: (b.reworkLineId ? returns.find(x => x.id === b.reworkLineId)?.gatePassNo : rec?.gatePassNo) ?? null, fabric: lot.itemName,
      colour: shade?.name ?? null, colourRef: shade ? colourRef(shade) : null,
      process: (dye?.d.processes ?? rec?.r.processes ?? null)?.join(" + ") ?? null,
      rework: !!b.reworkLineId,
      greyTotal, effectiveOut: effective, deliveredBefore: kg2(delivered),
      // A line posted before the challan has no stored grey: its share is worked out by weight.
      greyBefore: kg2(before.reduce((s, g) => s + ((g.challan as ChallanLine | null)?.grey ?? (greyTotal != null && effective > 0 ? (greyTotal * num(g.qty)) / effective : 0)), 0)),
      rollsLeft: rolls == null ? null : Math.max(0, rolls - sentRolls),
    });
  }
  return out;
}
