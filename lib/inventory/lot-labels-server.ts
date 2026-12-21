/**
 * Read-only db half of lot labels and the scan lookup. Every query is scoped to the organisation; nothing is written.
 */

import { db } from "@/db";
import { apItems, goodsReceiptLines, goodsReceipts, inventoryLotLocations, inventoryLots, parties, stockLocations } from "@/db/schema";
import { and, eq, inArray, sql } from "drizzle-orm";
import { MAX_LABELS, normaliseScan, type LabelLot } from "@/lib/inventory/lot-labels";

const isUuid = (s: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);
const num = (v: unknown) => Number(v) || 0;

async function labelLots(orgId: string, ids: string[]): Promise<LabelLot[]> {
  if (!ids.length) return [];
  const rows = await db.select({
    id: inventoryLots.id, lotNo: inventoryLots.lotNo, itemName: apItems.name, uom: apItems.baseUom,
    origQty: inventoryLots.origQty, remaining: inventoryLots.remainingQty,
    supplierBatchNo: inventoryLots.supplierBatchNo, sourceLotNo: inventoryLots.sourceLotNo,
    expiryDate: inventoryLots.expiryDate, receivedDate: inventoryLots.receivedDate,
    supplierId: inventoryLots.supplierId, ownerId: inventoryLots.ownerPartyId,
  }).from(inventoryLots).innerJoin(apItems, eq(apItems.id, inventoryLots.itemId))
    .where(and(eq(inventoryLots.orgId, orgId), inArray(inventoryLots.id, ids)));
  const partyIds = [...new Set(rows.flatMap(r => [r.supplierId, r.ownerId]).filter((x): x is string => !!x))];
  const names = new Map<string, string>();
  if (partyIds.length) {
    for (const p of await db.select({ id: parties.id, name: parties.name }).from(parties).where(and(eq(parties.orgId, orgId), inArray(parties.id, partyIds)))) names.set(p.id, p.name);
  }
  const byId = new Map(rows.map(r => [r.id, r]));
  // Keep the order the caller asked for.
  return ids.flatMap(id => {
    const r = byId.get(id);
    if (!r) return [];
    return [{
      lotId: r.id, lotNo: r.lotNo, itemName: r.itemName, uom: r.uom,
      // A label shows the lot's size as received; stock already used still prints what the lot was.
      qty: num(r.origQty),
      supplierBatchNo: r.supplierBatchNo, sourceLotNo: r.sourceLotNo, expiryDate: r.expiryDate, receivedDate: r.receivedDate,
      supplierName: r.supplierId ? names.get(r.supplierId) ?? null : null,
      ownerName: r.ownerId ? names.get(r.ownerId) ?? null : null,
    }];
  });
}

/** The lots named, in order. Unknown ids and other organisations' lots are simply absent. */
export async function labelLotsByIds(orgId: string, rawIds: string[]): Promise<LabelLot[]> {
  const ids = [...new Set(rawIds.filter(isUuid))].slice(0, MAX_LABELS);
  return labelLots(orgId, ids);
}

/** Every lot a goods receipt created (one per line). Returns null when the receipt is not this organisation's. */
export async function labelLotsByReceipt(orgId: string, receiptId: string): Promise<{ receiptNo: string | null; lots: LabelLot[] } | null> {
  if (!isUuid(receiptId)) return null;
  const [rc] = await db.select({ id: goodsReceipts.id, receiptNo: goodsReceipts.receiptNo }).from(goodsReceipts)
    .where(and(eq(goodsReceipts.orgId, orgId), eq(goodsReceipts.id, receiptId))).limit(1);
  if (!rc) return null;
  const lines = await db.select({ lotId: goodsReceiptLines.lotId }).from(goodsReceiptLines)
    .where(and(eq(goodsReceiptLines.orgId, orgId), eq(goodsReceiptLines.receiptId, receiptId)));
  const ids = [...new Set(lines.map(l => l.lotId).filter((x): x is string => !!x))];
  return { receiptNo: rc.receiptNo, lots: await labelLots(orgId, ids) };
}

export type LotLookupRow = {
  id: string; lotNo: string | null; itemId: string; itemName: string; baseUom: string | null; status: string;
  remainingQty: number; expiryDate: string | null; supplierBatchNo: string | null; sourceLotNo: string | null;
  ownerPartyId: string | null; placements: { locationId: string; code: string; name: string; qty: number }[];
};
export type LotLookup = { code: string; matchedOn: "lot_no" | "supplier_batch" | "source_lot" | null; lots: LotLookupRow[] };

/**
 * Resolve a scanned code to lot(s). The internal lot number is unique, so a hit there is exactly one lot. Only when nothing
 * carries that internal number do we look at the supplier's batch and the customer's own lot number, which may match
 * several lots; the caller then has to choose, we never guess.
 */
export async function lookupLot(orgId: string, raw: string): Promise<LotLookup> {
  const code = normaliseScan(raw);
  const empty: LotLookup = { code, matchedOn: null, lots: [] };
  if (!code) return empty;
  const sel = {
    id: inventoryLots.id, lotNo: inventoryLots.lotNo, itemId: inventoryLots.itemId, itemName: apItems.name, baseUom: apItems.baseUom,
    status: inventoryLots.status, remaining: inventoryLots.remainingQty, expiryDate: inventoryLots.expiryDate,
    supplierBatchNo: inventoryLots.supplierBatchNo, sourceLotNo: inventoryLots.sourceLotNo, ownerPartyId: inventoryLots.ownerPartyId,
  };
  const find = (col: any) => db.select(sel).from(inventoryLots).innerJoin(apItems, eq(apItems.id, inventoryLots.itemId))
    .where(and(eq(inventoryLots.orgId, orgId), sql`lower(${col}) = lower(${code})`)).limit(25);

  let matchedOn: LotLookup["matchedOn"] = "lot_no";
  let rows = await find(inventoryLots.lotNo);
  if (!rows.length) { matchedOn = "supplier_batch"; rows = await find(inventoryLots.supplierBatchNo); }
  if (!rows.length) { matchedOn = "source_lot"; rows = await find(inventoryLots.sourceLotNo); }
  if (!rows.length) return empty;

  const places = await db.select({ lotId: inventoryLotLocations.lotId, locationId: stockLocations.id, code: stockLocations.code, name: stockLocations.name, qty: inventoryLotLocations.qty })
    .from(inventoryLotLocations).innerJoin(stockLocations, eq(stockLocations.id, inventoryLotLocations.locationId))
    .where(and(eq(inventoryLotLocations.orgId, orgId), inArray(inventoryLotLocations.lotId, rows.map(r => r.id))));
  return {
    code, matchedOn,
    lots: rows.map(r => ({
      id: r.id, lotNo: r.lotNo, itemId: r.itemId, itemName: r.itemName, baseUom: r.baseUom, status: r.status,
      remainingQty: num(r.remaining), expiryDate: r.expiryDate, supplierBatchNo: r.supplierBatchNo, sourceLotNo: r.sourceLotNo,
      ownerPartyId: r.ownerPartyId,
      placements: places.filter(p => p.lotId === r.id && num(p.qty) > 0).map(p => ({ locationId: p.locationId, code: p.code, name: p.name, qty: num(p.qty) })),
    })),
  };
}
