/** What helps someone plan the batches of a dye lot. Reads only: it suggests, and the planner decides. */

import { db } from "@/db";
import { and, desc, eq, isNotNull, ne } from "drizzle-orm";
import { dyeLots, formulas, processBatches } from "@/db/schema";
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
  const [[last], { machines, batches, stops }] = await Promise.all([
    // The same shade of the same customer: a shade belongs to one customer. Only a formula still approved is offered.
    db.select({ id: formulas.id, from: dyeLots.dyeLotNo }).from(processBatches)
      .innerJoin(dyeLots, eq(dyeLots.id, processBatches.dyeLotId)).innerJoin(formulas, eq(formulas.id, processBatches.formulaId))
      .where(and(eq(processBatches.orgId, orgId), eq(dyeLots.shadeId, lot.shadeId), eq(formulas.status, "Approved"), isNotNull(processBatches.formulaId), ne(processBatches.status, "Cancelled")))
      .orderBy(desc(processBatches.createdAt)).limit(1),
    scheduleFacts(orgId, tz),
  ]);
  const range = Array.from({ length: LOOK_AHEAD }, (_, i) => addDay(today, i));
  return {
    formulaId: last?.id ?? null, formulaFrom: last?.from ?? null, expectedDate: lot.expectedDate,
    days: machines.flatMap(m => machineCells(m, batches, stops, range, tz).map(c => ({ machineId: m.id, day: c.day, booked: c.bookedHours, available: c.availableHours, cycle: m.cycleHours ?? 0 }))),
  };
}
