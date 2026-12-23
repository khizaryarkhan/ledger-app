/**
 * The database half of on-time delivery. Read-only. A dye lot is fully delivered when all its fabric has been through a
 * first-pass batch, no batch is still open, and nothing that came out is left to send. Rework returns do not reopen it.
 */

import { db } from "@/db";
import { and, eq, inArray } from "drizzle-orm";
import { customerDeliveries, customerDeliveryLines, dyeLotLines, dyeLots, lotJobCards, parties, processBatches, processBatchLots, shades } from "@/db/schema";
import { apportion } from "@/lib/dyeing/loss";
import { daysLate, onTimeStatus, score } from "@/lib/dyeing/on-time";

const num = (v: unknown) => Number(v ?? 0);

export async function onTimeReport(orgId: string, today: string, from: string | null, to: string | null) {
  const [lots, lines, batches, cards] = await Promise.all([
    db.select({ d: dyeLots, customer: parties.name, shade: shades.name }).from(dyeLots)
      .innerJoin(parties, eq(parties.id, dyeLots.partyId)).innerJoin(shades, eq(shades.id, dyeLots.shadeId)).where(eq(dyeLots.orgId, orgId)),
    db.select().from(dyeLotLines).where(eq(dyeLotLines.orgId, orgId)),
    db.select().from(processBatches).where(eq(processBatches.orgId, orgId)),
    db.select({ lotId: lotJobCards.lotId, date: lotJobCards.promisedDate }).from(lotJobCards).where(eq(lotJobCards.orgId, orgId)),
  ]);
  const live = batches.filter(b => b.dyeLotId && b.status !== "Cancelled" && !b.reworkLineId);
  const ids = live.map(b => b.id);
  const [shares, gone] = ids.length ? await Promise.all([
    db.select().from(processBatchLots).where(and(eq(processBatchLots.orgId, orgId), inArray(processBatchLots.batchId, ids))),
    db.select({ batchId: customerDeliveryLines.batchId, lotId: customerDeliveryLines.lotId, qty: customerDeliveryLines.qtyOut, date: customerDeliveries.deliveryDate })
      .from(customerDeliveryLines).innerJoin(customerDeliveries, eq(customerDeliveries.id, customerDeliveryLines.deliveryId))
      .where(and(eq(customerDeliveryLines.orgId, orgId), eq(customerDeliveries.status, "Posted"), inArray(customerDeliveryLines.batchId, ids))),
  ]) : [[], []];
  const cardDate = new Map(cards.map(c => [c.lotId, c.date]));

  /** The date of the delivery that completed the lot, or null while anything is still with us. */
  function finalDate(dyeLotId: string): string | null {
    const mine = live.filter(b => b.dyeLotId === dyeLotId);
    if (!mine.length || mine.some(b => b.status !== "Done")) return null;
    const firstPass = new Set(mine.filter(b => !b.rerunOfId).map(b => b.id));
    for (const l of lines.filter(x => x.dyeLotId === dyeLotId)) {
      const batched = shares.filter(s => s.lotId === l.lotId && firstPass.has(s.batchId)).reduce((n, s) => n + num(s.qty), 0);
      if (batched < num(l.kg) - 0.01) return null;
    }
    let last: string | null = null;
    for (const b of mine) {
      const src = shares.filter(s => s.batchId === b.id).map(s => ({ lotId: s.lotId, qty: num(s.qty), outQty: s.outQty == null ? null : num(s.outQty) }));
      const reruns = new Set(mine.filter(r => r.rerunOfId === b.id).map(r => r.id));
      for (const p of apportion(num(b.actualInQty), num(b.actualOutQty), src)) {
        const rerun = shares.filter(s => reruns.has(s.batchId) && s.lotId === p.lotId).reduce((n, s) => n + num(s.qty), 0);
        const sent = gone.filter(g => g.batchId === b.id && g.lotId === p.lotId);
        if (sent.reduce((n, g) => n + num(g.qty), 0) < p.outQty - Math.min(rerun, p.outQty) - 0.01) return null;
        for (const g of sent) { const day = String(g.date).slice(0, 10); if (!last || day > last) last = day; }
      }
    }
    return last;
  }

  const rows = lots.map(({ d, customer, shade }) => {
    // The lot's own date; without one, the earliest date promised on its fabric at receiving.
    const fromCards = lines.filter(l => l.dyeLotId === d.id).map(l => cardDate.get(l.lotId)).filter(Boolean).sort()[0] ?? null;
    const facts = { expectedDate: d.expectedDate ?? fromCards, finalDate: finalDate(d.id), labDip: d.labDip, labDipApprovedOn: d.labDipApprovedOn };
    return {
      id: d.id, dyeLotNo: d.dyeLotNo, customerId: d.partyId, customer, shade, ...facts,
      status: onTimeStatus(facts, today), daysLate: daysLate(facts.expectedDate, facts.finalDate ?? today),
    };
  }).filter(r => (!from && !to) || (!!r.expectedDate && (!from || r.expectedDate >= from) && (!to || r.expectedDate <= to)))
    .sort((a, b) => String(b.expectedDate ?? "").localeCompare(String(a.expectedDate ?? "")));

  const customers = [...new Set(rows.map(r => r.customerId))].map(id => {
    const mine = rows.filter(r => r.customerId === id);
    return { customerId: id, customer: mine[0].customer, ...score(mine.map(r => r.status)) };
  }).sort((a, b) => a.customer.localeCompare(b.customer));
  return { overall: score(rows.map(r => r.status)), customers, lots: rows };
}
