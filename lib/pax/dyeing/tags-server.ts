/** Everything a batch can be split by, for any set of batches (database half, reads only). Shared by every agent's datasets. */

import { db } from "@/db";
import { and, eq, inArray } from "drizzle-orm";
import { dyeLots, parties, processBatches, processBatchLots, workCentres } from "@/db/schema";
import { ordersOfLots } from "@/lib/dyeing/order-links";
import { shadeByBatch } from "@/lib/dyeing/preflight-server";

export async function tagsOf(orgId: string, ids: string[]) {
  if (!ids.length) return new Map<string, { dims: Record<string, string | null>; href: string }>();
  const [rows, shades, shares] = await Promise.all([
    db.select({ id: processBatches.id, no: processBatches.batchNo, dyeLotId: processBatches.dyeLotId, lot: dyeLots.dyeLotNo, machine: workCentres.name, customer: parties.name, operator: processBatches.operator, snap: processBatches.formulaSnapshot })
      .from(processBatches).innerJoin(workCentres, eq(workCentres.id, processBatches.workCentreId)).leftJoin(dyeLots, eq(dyeLots.id, processBatches.dyeLotId)).leftJoin(parties, eq(parties.id, processBatches.ownerPartyId))
      .where(and(eq(processBatches.orgId, orgId), inArray(processBatches.id, ids))),
    shadeByBatch(orgId, ids),
    db.select({ batchId: processBatchLots.batchId, lotId: processBatchLots.lotId }).from(processBatchLots).where(and(eq(processBatchLots.orgId, orgId), inArray(processBatchLots.batchId, ids))),
  ]);
  const orders = await ordersOfLots(orgId, [...new Set(shares.map(s => s.lotId))]), of = new Map<string, Set<string>>();
  for (const s of shares) { const o = orders.get(s.lotId); if (o) (of.get(s.batchId) ?? of.set(s.batchId, new Set()).get(s.batchId)!).add(o.customerRef ? `${o.customerRef} (${o.orderNo})` : o.orderNo); }
  return new Map(rows.map(r => {
    const s = shades.get(r.id), f = r.snap as { code?: string; name?: string } | null;
    return [r.id, {
      href: r.dyeLotId ? `/supply-chain/dye-lots/${r.dyeLotId}` : "/supply-chain/loads",
      dims: {
        batch: r.no ?? "Batch", machine: r.machine, customer: r.customer, operator: r.operator?.trim() || null, formula: f?.code ? `${f.code}${f.name ? ` ${f.name}` : ""}` : null, dye_lot: r.lot,
        shade: s?.name ?? null, colour: s?.colour ?? null, depth: s?.depth ?? null, order: of.has(r.id) ? [...of.get(r.id)!].sort().join(", ") : null,
      },
    }] as const;
  }));
}
export type Tags = Awaited<ReturnType<typeof tagsOf>>;
export const tagged = (tags: Tags, id: string) => tags.get(id) ?? { href: "/supply-chain/loads", dims: { batch: "Batch" } as Record<string, string | null> };
