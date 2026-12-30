/** What helps someone plan the batches of a dye lot. Reads only: it suggests, and the planner decides. */

import { db } from "@/db";
import { and, desc, eq, isNotNull, isNull, ne, sql } from "drizzle-orm";
import { colourApprovalFabrics, colourApprovals, dyeLotLines, dyeLots, formulas, inventoryLots, processBatches } from "@/db/schema";
import { LedgerValidationError } from "@/lib/ledger";
import { addDay, machineCells } from "@/lib/dyeing/schedule";
import { scheduleFacts, tzOf } from "@/lib/dyeing/schedule-server";

/** How many days ahead a free day is looked for. */
const LOOK_AHEAD = 21;

export async function planningHints(orgId: string, dyeLotId: string, today: unknown, tzRaw: unknown) {
  if (typeof today !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(today)) throw new LedgerValidationError("Choose a date.");
  if (!/^[0-9a-f-]{36}$/i.test(dyeLotId)) throw new LedgerValidationError("Dye lot not found.");
  const tz = tzOf(tzRaw);
  const [lot] = await db.select().from(dyeLots).where(and(eq(dyeLots.orgId, orgId), eq(dyeLots.id, dyeLotId))).limit(1);
  if (!lot) throw new LedgerValidationError("Dye lot not found.");
  const [[approved], [last], { machines, batches, stops }] = await Promise.all([
    // The customer's approval of this shade comes first: its current formula, for the fabric this lot holds most of.
    db.select({ id: formulas.id, from: colourApprovals.approvalNo }).from(dyeLotLines)
      .innerJoin(inventoryLots, eq(inventoryLots.id, dyeLotLines.lotId))
      .innerJoin(colourApprovalFabrics, and(eq(colourApprovalFabrics.orgId, orgId), eq(colourApprovalFabrics.shadeId, lot.shadeId), eq(colourApprovalFabrics.itemId, inventoryLots.itemId)))
      .innerJoin(colourApprovals, and(eq(colourApprovals.id, colourApprovalFabrics.approvalId), isNull(colourApprovals.withdrawnOn)))
      .innerJoin(formulas, and(eq(formulas.id, colourApprovals.formulaId), eq(formulas.status, "Approved")))
      .where(and(eq(dyeLotLines.orgId, orgId), eq(dyeLotLines.dyeLotId, dyeLotId))).groupBy(formulas.id, colourApprovals.approvalNo).orderBy(desc(sql`sum(${dyeLotLines.kg})`)).limit(1),
    // The same shade of the same customer: a shade belongs to one customer. Only a formula still approved is offered.
    db.select({ id: formulas.id, from: dyeLots.dyeLotNo }).from(processBatches)
      .innerJoin(dyeLots, eq(dyeLots.id, processBatches.dyeLotId)).innerJoin(formulas, eq(formulas.id, processBatches.formulaId))
      .where(and(eq(processBatches.orgId, orgId), eq(dyeLots.shadeId, lot.shadeId), eq(formulas.status, "Approved"), isNotNull(processBatches.formulaId), ne(processBatches.status, "Cancelled")))
      .orderBy(desc(processBatches.createdAt)).limit(1),
    scheduleFacts(orgId, tz),
  ]);
  const range = Array.from({ length: LOOK_AHEAD }, (_, i) => addDay(today, i));
  return {
    formulaId: approved?.id ?? last?.id ?? null, formulaFrom: approved ? `Approved by the customer, ${approved.from}` : last ? `Last used for this colour, on ${last.from}` : null, expectedDate: lot.expectedDate,
    days: machines.flatMap(m => machineCells(m, batches, stops, range, tz).map(c => ({ machineId: m.id, day: c.day, booked: c.bookedHours, available: c.availableHours, cycle: m.cycleHours ?? 0 }))),
  };
}
