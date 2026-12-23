/** Which dye lots received lots are in. Kept apart so stock, roll and batch code can ask without importing the dye lot server. */

import { db } from "@/db";
import { and, eq, inArray, sql } from "drizzle-orm";
import { dyeLotLines, dyeLots, processBatches, processBatchLots } from "@/db/schema";
import { LedgerValidationError } from "@/lib/ledger";

/** lot id -> the dye lot numbers that take from it. */
export async function dyeLotNosByLot(orgId: string, lotIds: string[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (!lotIds.length) return out;
  const rows = await db.select({ lotId: dyeLotLines.lotId, no: dyeLots.dyeLotNo }).from(dyeLotLines)
    .innerJoin(dyeLots, eq(dyeLots.id, dyeLotLines.dyeLotId))
    .where(and(eq(dyeLotLines.orgId, orgId), inArray(dyeLotLines.lotId, lotIds)));
  for (const r of rows) out.set(r.lotId, [...(out.get(r.lotId) ?? []), r.no]);
  return out;
}

/** A line in a dye lot is planned there, and cannot be converted, merged or re-listed from under it. */
export async function assertNotInDyeLot(orgId: string, lotIds: string[], then: string) {
  const nos = [...new Set([...(await dyeLotNosByLot(orgId, lotIds)).values()].flat())];
  if (nos.length) throw new LedgerValidationError(`These goods are in dye lot ${nos.join(", ")}. ${then}`);
}

/** A dye lot with no lines left is removed, so a mistyped number can be given again. */
export async function dropUnusedDyeLot(orgId: string, dyeLotId: string) {
  await db.delete(dyeLots).where(and(eq(dyeLots.orgId, orgId), eq(dyeLots.id, dyeLotId),
    sql`not exists (select 1 from dye_lot_lines l where l.dye_lot_id = ${dyeLotId})`));
}

export async function isDyeLotBatch(orgId: string, batchId: string) {
  if (!/^[0-9a-f-]{36}$/i.test(batchId)) return false;
  const [row] = await db.select({ dyeLotId: processBatches.dyeLotId }).from(processBatches).where(and(eq(processBatches.orgId, orgId), eq(processBatches.id, batchId))).limit(1);
  return !!row?.dyeLotId;
}

/** A batch of this dye lot has started (or finished): its lines and number are fixed from then on. */
export async function dyeLotStarted(orgId: string, dyeLotId: string) {
  const [row] = await db.select({ id: processBatches.id }).from(processBatches)
    .innerJoin(processBatchLots, eq(processBatchLots.batchId, processBatches.id))
    .where(and(eq(processBatches.orgId, orgId), eq(processBatches.dyeLotId, dyeLotId), inArray(processBatches.status, ["Running", "Done"]))).limit(1);
  return !!row;
}
