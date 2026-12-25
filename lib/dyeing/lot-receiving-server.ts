/**
 * The receiving details of a lot (0174), database half: read them, and carry them to lots made from others.
 * Words, picks and measures only; nothing here moves stock or posts.
 */

import { db } from "@/db";
import { and, eq, inArray, sql } from "drizzle-orm";
import { lotReceiving, shades } from "@/db/schema";
import { carryReceivingFields } from "@/lib/dyeing/receiving";

export type LotReceivingView = { shade: string | null; shadeId: string | null; dyeLot: string | null; dyeLots: { id: string; no: string }[]; receiptId: string | null; process: string | null; pdoNo: string | null; styleNo: string | null };

export async function receivingByLot(orgId: string, lotIds: string[]): Promise<Map<string, LotReceivingView>> {
  if (!lotIds.length) return new Map();
  const rows = await db.select({
    lotId: lotReceiving.lotId, shadeId: lotReceiving.shadeId, shade: shades.name, dyeLot: sql<string | null>`(select string_agg(d.dye_lot_no, ', ') from dye_lot_lines l join dye_lots d on d.id = l.dye_lot_id where l.lot_id = lot_receiving.lot_id)`,
    dyeLots: sql<{ id: string; no: string }[]>`(select coalesce(json_agg(json_build_object('id', d.id, 'no', d.dye_lot_no) order by d.dye_lot_no), '[]'::json) from dye_lot_lines l join dye_lots d on d.id = l.dye_lot_id where l.lot_id = lot_receiving.lot_id)`,
    receiptId: lotReceiving.receiptId,
    process: sql<string | null>`array_to_string(${lotReceiving.processes}, ' + ')`, pdoNo: lotReceiving.pdoNo, styleNo: lotReceiving.styleNo,
  }).from(lotReceiving)
    .leftJoin(shades, eq(shades.id, lotReceiving.shadeId))
    .where(and(eq(lotReceiving.orgId, orgId), inArray(lotReceiving.lotId, lotIds)));
  return new Map(rows.map(({ lotId, ...r }) => [lotId, r]));
}

export async function carryReceiving(orgId: string, fromLotIds: string[], toLotIds: string[]) {
  if (!fromLotIds.length || !toLotIds.length) return;
  const rows = await db.select().from(lotReceiving).where(and(eq(lotReceiving.orgId, orgId), inArray(lotReceiving.lotId, fromLotIds)));
  const byLot = new Map(rows.map(r => [r.lotId, r]));
  const kept = carryReceivingFields(fromLotIds.map(id => byLot.get(id) ?? null));
  if (kept) await db.insert(lotReceiving).values(toLotIds.map(lotId => ({ ...kept, orgId, lotId }) as typeof lotReceiving.$inferInsert));
}
