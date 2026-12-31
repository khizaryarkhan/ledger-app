/** What the formula said against what was issued from stock, per batch and ingredient (database half, reads only). Shared by the use report and the cost report. */

import { db } from "@/db";
import { and, eq, inArray, sql } from "drizzle-orm";
import { apItems, inventoryMovements } from "@/db/schema";
import { usageFromSnapshot } from "@/lib/dyeing/consumption";

export type IngredientLine = { itemId: string; item: string | null; uom: string; standard: number; actual: number; added: number; variance: number; cost: number };
const num = (v: unknown) => Number(v ?? 0);

export async function ingredientFacts(orgId: string, batches: { id: string; snap: unknown; additions: unknown }[]): Promise<Map<string, IngredientLine[]>> {
  if (!batches.length) return new Map();
  const moves = await db.select({ batchId: inventoryMovements.refId, itemId: inventoryMovements.itemId, name: apItems.name, uom: apItems.baseUom, qty: sql<string>`sum(-${inventoryMovements.qty})`, cost: sql<string>`sum(abs(${inventoryMovements.totalCost}))` })
    .from(inventoryMovements).innerJoin(apItems, eq(apItems.id, inventoryMovements.itemId)).where(and(eq(inventoryMovements.orgId, orgId), eq(inventoryMovements.refType, "ProcessLoad"), inArray(inventoryMovements.refId, batches.map(b => b.id))))
    .groupBy(inventoryMovements.refId, inventoryMovements.itemId, apItems.name, apItems.baseUom);
  const issued = new Map<string, typeof moves>();
  for (const m of moves) issued.get(m.batchId!)?.push(m) ?? issued.set(m.batchId!, [m]);
  return new Map(batches.map(r => {
    const std = new Map(usageFromSnapshot(r.snap as any).map(u => [u.itemId, u])), out = issued.get(r.id) ?? [], added = new Map<string, number>();
    for (const a of (Array.isArray(r.additions) ? r.additions : []) as { itemId: string; qty: number }[]) added.set(a.itemId, (added.get(a.itemId) ?? 0) + num(a.qty));
    return [r.id, [...new Set([...std.keys(), ...out.map(o => o.itemId)])].map((itemId): IngredientLine => {
      const o = out.find(x => x.itemId === itemId), s = std.get(itemId), standard = s?.qty ?? 0, actual = num(o?.qty), variance = actual - standard;
      return { itemId, item: o?.name ?? s?.itemName ?? null, uom: o?.uom ?? s?.baseUom ?? "", standard, actual, added: added.get(itemId) ?? 0, variance: Math.abs(variance) < 1e-6 ? 0 : variance, cost: num(o?.cost) };
    })] as const;
  }));
}
