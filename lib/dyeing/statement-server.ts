/**
 * Customer stock statement and goods-in-process: the db half of lib/dyeing/statement.ts. READ-ONLY: it writes nothing, never reads or
 * posts to the ledger, and shows quantity and lot numbers only. Every query is scoped to the organisation and, for a statement, to ONE
 * customer. The figures come from records that already exist: the movements of the customer's lots, the delivery lines and the loads.
 */

import { db } from "@/db";
import { and, eq, inArray, sql } from "drizzle-orm";
import { apItems, customerDeliveries, customerDeliveryLines, inventoryLots, parties, processBatchLots, processBatches } from "@/db/schema";
import { LedgerValidationError } from "@/lib/ledger";
import { roundQty } from "@/lib/inventory/round";
import { inProcess, isActive, periodError, statementRow, totalsByUom, type StatementRow } from "@/lib/dyeing/statement";

const num = (v: unknown) => Number(v ?? 0);
const fail = (m: string): never => { throw new LedgerValidationError(m); };
const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuid = (v: unknown): v is string => typeof v === "string" && uuidRe.test(v);
const isDay = (v: unknown): v is string => {
  const m = typeof v === "string" ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(v) : null;
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dim = [31, y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][mo - 1];
  return mo >= 1 && mo <= 12 && d >= 1 && d <= dim;
};
const rowsOf = (r: any): any[] => (r?.rows ?? r) as any[];

/** Goods in process added up per unit of measure. */
export type WipTotal = { uom: string; held: number; awaiting: number; planned: number; running: number; finished: number; unexplained: number };

/** What one customer's lots held, received, converted, delivered and lost in a period, lot by lot, with a check against what each lot holds. */
export async function customerStatement(orgId: string, partyId: unknown, from: unknown, to: unknown) {
  if (!isUuid(partyId)) fail("Choose a customer.");
  const bad = periodError(from, to, isDay);
  if (bad) fail(bad);
  const f = String(from), t = String(to), pid = String(partyId);
  const [party] = await db.select({ id: parties.id, name: parties.name }).from(parties).where(and(eq(parties.id, pid), eq(parties.orgId, orgId), eq(parties.partyType, "customer"))).limit(1);
  if (!party) return fail("That customer was not found.");

  // One pass over the movements of this customer's lots, grouped by lot. The date is the movement's own day (its created day when none).
  const sums = rowsOf(await db.execute(sql`
    select x.lot_id,
      coalesce(sum(case when x.d < ${f}::date then x.qty end), 0) as opening,
      coalesce(sum(case when x.d between ${f}::date and ${t}::date and x.movement_type = 'receipt' then x.qty end), 0) as received,
      coalesce(sum(case when x.d between ${f}::date and ${t}::date and x.movement_type = 'rework_return' then x.qty end), 0) as rework,
      coalesce(sum(case when x.d between ${f}::date and ${t}::date and x.movement_type in ('relot_in', 'relot_out') then x.qty end), 0) as converted,
      coalesce(sum(case when x.d between ${f}::date and ${t}::date and x.movement_type = 'deliver_owned' then -x.qty end), 0) as released,
      coalesce(sum(case when x.d between ${f}::date and ${t}::date and x.movement_type not in ('receipt', 'rework_return', 'relot_in', 'relot_out', 'deliver_owned') then x.qty end), 0) as other,
      coalesce(sum(case when x.d > ${t}::date then x.qty end), 0) as after
    from (
      select m.lot_id, m.movement_type, m.qty, coalesce(m.movement_date, m.created_at::date) as d
      from inventory_movements m join inventory_lots l on l.id = m.lot_id
      where m.org_id = ${orgId} and l.org_id = ${orgId} and l.owner_party_id = ${pid}
    ) x group by x.lot_id`));
  if (!sums.length) return { customer: party, from: f, to: t, rows: [], totals: [], balanced: true, unbalanced: 0 };

  const lotIds = sums.map(s => String(s.lot_id));
  const [lots, outs] = await Promise.all([
    db.select({ id: inventoryLots.id, lotNo: inventoryLots.lotNo, sourceLotNo: inventoryLots.sourceLotNo, descriptor: inventoryLots.descriptor, remaining: inventoryLots.remainingQty, itemName: apItems.name, uom: apItems.baseUom })
      .from(inventoryLots).innerJoin(apItems, eq(apItems.id, inventoryLots.itemId)).where(and(eq(inventoryLots.orgId, orgId), inArray(inventoryLots.id, lotIds))),
    db.select({
      lotId: customerDeliveryLines.lotId, out: sql<string>`sum(${customerDeliveryLines.qtyOut})`,
      reworkOut: sql<string>`coalesce(sum(${customerDeliveryLines.qtyOut}) filter (where ${processBatches.reworkLineId} is not null), 0)`,
      reworkReleased: sql<string>`coalesce(sum(${customerDeliveryLines.releasedQty}) filter (where ${processBatches.reworkLineId} is not null), 0)`,
    })
      .from(customerDeliveryLines).innerJoin(customerDeliveries, eq(customerDeliveries.id, customerDeliveryLines.deliveryId))
      .innerJoin(processBatches, eq(processBatches.id, customerDeliveryLines.batchId))
      .where(and(eq(customerDeliveryLines.orgId, orgId), inArray(customerDeliveryLines.lotId, lotIds), eq(customerDeliveries.status, "Posted"),
        sql`${customerDeliveries.deliveryDate} between ${f}::date and ${t}::date`)).groupBy(customerDeliveryLines.lotId),
  ]);
  const lotBy = new Map(lots.map(l => [l.id, l]));
  const outBy = new Map(outs.map(o => [o.lotId, num(o.out)]));
  const reworkBy = new Map(outs.map(o => [o.lotId, { reworkOut: roundQty(num(o.reworkOut)), reworkReleased: roundQty(num(o.reworkReleased)) }]));

  const rows = sums.flatMap(s => {
    const lot = lotBy.get(String(s.lot_id));
    if (!lot) return [];
    const released = roundQty(num(s.released));
    // The lot held this much at the end date: what it holds now, less anything that moved after that date.
    const heldAtEnd = roundQty(num(lot.remaining) - num(s.after));
    const r = statementRow({
      lotId: lot.id, opening: roundQty(num(s.opening)), received: roundQty(num(s.received)), converted: roundQty(num(s.converted)),
      other: roundQty(num(s.other)), released, deliveredOut: outBy.has(lot.id) ? roundQty(outBy.get(lot.id)!) : released,
      rework: roundQty(num(s.rework)), ...reworkBy.get(lot.id),
    }, heldAtEnd);
    return [{ ...r, lotNo: lot.lotNo, sourceLotNo: lot.sourceLotNo, descriptor: lot.descriptor, itemName: lot.itemName, uom: lot.uom }];
  }).filter(r => isActive(r as StatementRow))
    .sort((a, b) => String(a.sourceLotNo ?? a.lotNo).localeCompare(String(b.sourceLotNo ?? b.lotNo)));
  const unbalanced = rows.filter(r => !r.balances).length;
  return { customer: party, from: f, to: t, rows, totals: totalsByUom(rows), balanced: unbalanced === 0, unbalanced };
}

/**
 * Goods a customer owns that are still held, and where each is in the work. Right now (not as at a date): awaiting processing, planned,
 * running, or finished and waiting to be handed back. Optionally for one customer.
 */
export async function goodsInProcess(orgId: string, partyId?: unknown) {
  if (partyId != null && partyId !== "" && !isUuid(partyId)) fail("That customer is not valid.");
  const conds = [eq(inventoryLots.orgId, orgId), sql`${inventoryLots.ownerPartyId} is not null`, eq(inventoryLots.status, "Open")];
  if (partyId) conds.push(eq(inventoryLots.ownerPartyId, String(partyId)));
  const lots = await db.select({
    id: inventoryLots.id, lotNo: inventoryLots.lotNo, sourceLotNo: inventoryLots.sourceLotNo, partyId: inventoryLots.ownerPartyId, partyName: parties.name,
    remaining: inventoryLots.remainingQty, itemName: apItems.name, uom: apItems.baseUom, receivedDate: inventoryLots.receivedDate,
  }).from(inventoryLots).innerJoin(apItems, eq(apItems.id, inventoryLots.itemId)).leftJoin(parties, eq(parties.id, inventoryLots.ownerPartyId)).where(and(...conds));
  if (!lots.length) return { rows: [], totals: [] as WipTotal[] };
  const ids = lots.map(l => l.id);

  const [loaded, freed] = await Promise.all([
    // First-time loads only: a re-run reprocesses goods the original load already holds.
    db.select({ lotId: processBatchLots.lotId, status: processBatches.status, qty: sql<string>`sum(${processBatchLots.qty})` })
      .from(processBatchLots).innerJoin(processBatches, eq(processBatches.id, processBatchLots.batchId))
      .where(and(eq(processBatchLots.orgId, orgId), inArray(processBatchLots.lotId, ids), inArray(processBatches.status, ["Planned", "Running", "Done"]), sql`(${processBatches.rerunOfId} is null or ${processBatches.fromReturn})`))
      .groupBy(processBatchLots.lotId, processBatches.status),
    db.select({ lotId: customerDeliveryLines.lotId, qty: sql<string>`sum(${customerDeliveryLines.releasedQty})` })
      .from(customerDeliveryLines).innerJoin(customerDeliveries, eq(customerDeliveries.id, customerDeliveryLines.deliveryId))
      .where(and(eq(customerDeliveryLines.orgId, orgId), inArray(customerDeliveryLines.lotId, ids), eq(customerDeliveries.status, "Posted"))).groupBy(customerDeliveryLines.lotId),
  ]);
  const q = (lotId: string, status: string) => num(loaded.find(l => l.lotId === lotId && l.status === status)?.qty);
  const releasedBy = new Map(freed.map(r => [r.lotId, num(r.qty)]));

  const rows = lots.map(l => {
    const p = inProcess({ remaining: num(l.remaining), planned: q(l.id, "Planned"), running: q(l.id, "Running"), finishedLoaded: q(l.id, "Done"), released: releasedBy.get(l.id) ?? 0 });
    return { lotId: l.id, lotNo: l.lotNo, sourceLotNo: l.sourceLotNo, partyId: l.partyId, partyName: l.partyName, itemName: l.itemName, uom: l.uom, receivedDate: l.receivedDate, held: roundQty(num(l.remaining)), ...p };
  }).filter(r => r.held > 1e-9).sort((a, b) => String(a.partyName).localeCompare(String(b.partyName)) || String(a.sourceLotNo ?? a.lotNo).localeCompare(String(b.sourceLotNo ?? b.lotNo)));

  const totals = new Map<string, WipTotal>();
  for (const r of rows) {
    const t = totals.get(r.uom ?? "") ?? { uom: r.uom ?? "", held: 0, awaiting: 0, planned: 0, running: 0, finished: 0, unexplained: 0 };
    for (const k of ["held", "awaiting", "planned", "running", "finished", "unexplained"] as const) t[k] = roundQty(t[k] + r[k]);
    totals.set(r.uom ?? "", t);
  }
  return { rows, totals: [...totals.values()] };
}
