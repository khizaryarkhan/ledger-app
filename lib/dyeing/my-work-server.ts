/** The facts My Work is built from (the rules are pure, in my-work.ts). Reads only, no money: the same functions the screens use. */

import { db } from "@/db";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { itemSupplierSkus, parties, shades } from "@/db/schema";
import { listLoads } from "@/lib/dyeing/batches-server";
import { dyehouseDashboard } from "@/lib/dyeing/dyehouse-server";
import { jobBoard } from "@/lib/dyeing/job-flow-server";
import { openThreads } from "@/lib/dyeing/customer-messages-server";
import { openSamples } from "@/lib/dyeing/samples-server";
import type { WorkFacts } from "@/lib/dyeing/my-work";

/** Who each item is bought from: the preferred supplier, else the first one linked. */
async function suppliersOf(orgId: string, itemIds: string[]) {
  if (!itemIds.length) return new Map<string, { id: string; name: string }>();
  const rows = await db.select({ itemId: itemSupplierSkus.itemId, id: parties.id, name: parties.name }).from(itemSupplierSkus)
    .innerJoin(parties, and(eq(parties.id, itemSupplierSkus.supplierId), eq(parties.orgId, orgId)))
    .where(and(eq(itemSupplierSkus.orgId, orgId), inArray(itemSupplierSkus.itemId, itemIds))).orderBy(desc(itemSupplierSkus.isPreferred), asc(itemSupplierSkus.createdAt));
  const out = new Map<string, { id: string; name: string }>();
  for (const r of rows) if (!out.has(r.itemId)) out.set(r.itemId, { id: r.id, name: r.name });
  return out;
}

export async function myWorkFacts(orgId: string, today: unknown, tz: unknown) {
  const loads = await listLoads(orgId);
  const [board, dash, samples, shadeList, messages] = await Promise.all([
    jobBoard(orgId, false, loads), dyehouseDashboard(orgId, today, tz, loads), openSamples(orgId),
    db.select({ id: shades.id, partyId: shades.partyId, name: shades.name }).from(shades).where(eq(shades.orgId, orgId)).orderBy(asc(shades.name)),
    openThreads(orgId),
  ]);
  const supplier = await suppliersOf(orgId, dash.shortages.map(s => s.itemId));
  const lotOf = new Map(loads.map(l => [l.id, l.dyeLotId]));
  const facts: Omit<WorkFacts, "waiting"> = {
    today: dash.today, messages, jobs: board.jobs, ordered: board.ordered,
    samples: samples.map(s => ({ id: s.id, sampleNo: s.sampleNo, partyId: s.partyId, partyName: s.partyName, shadeId: s.shadeId, answered: s.answered, sentOn: s.sentOn, colour: s.colour, stage: s.stage, rush: s.rush, tests: s.tests, testsLeft: s.testsLeft, statedFabric: s.statedFabric, fabric: s.itemName, neededBy: s.neededBy, tone: { colour: s.colourFamily, depth: s.depth }, customerSaid: s.customerSaid })),
    batches: loads.filter(l => l.status === "Planned" || l.status === "Running" || (l.status === "Done" && (l.left ?? 0) > 0)).map(l => ({
      id: l.id, batchNo: l.batchNo, status: l.status, dyeLotId: l.dyeLotId, dyeLotNo: l.dyeLotNo, drainedAt: l.drainedAt, consumed: l.consumed, weighed: l.weighed, quality: l.quality, left: l.left,
      machine: l.machine, plannedQty: l.plannedQty, plannedStart: l.plannedStart, ownerName: l.ownerName, shade: l.shade, colour: l.colour, depth: l.depth, promisedDate: l.promisedDate, formula: l.formula ? l.formula.code : null,
    })),
    shortages: dash.shortages.map(s => ({ itemId: s.itemId, name: s.name, uom: s.uom, short: s.short, batches: s.batches, supplierId: supplier.get(s.itemId)?.id ?? null, supplier: supplier.get(s.itemId)?.name ?? null })),
    expiring: dash.expiring.map(x => ({ lotId: x.lotId, name: x.name, lotNo: x.lotNo, risk: x.risk, expiryDate: x.expiryDate })),
    overDays: dash.capacity.flatMap(c => c.overDays.map(day => ({ machine: c.name, day }))),
    runningLong: dash.runningLong.map(b => ({ id: b.id, batchNo: b.batchNo, machine: b.machine, hours: b.hours, expected: b.expected })),
    toInvoice: dash.toInvoice.map(d => ({ id: d.id, deliveryNo: d.deliveryNo, customer: d.customer ?? "Customer", partyId: d.partyId, date: d.date, qty: d.qty })),
    // A dye lot's goods are delivered from its own job; these have none.
    readyLoose: dash.toDeliver.filter(d => !lotOf.get(d.batchId) && !d.blocked).map(d => ({ key: d.key, customer: d.customer, batchNo: d.batchNo, item: d.item, qty: d.qty })),
  };
  return { facts, waiting: board.waiting, shades: shadeList };
}
