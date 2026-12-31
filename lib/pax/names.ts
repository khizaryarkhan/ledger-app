// Turns the record ids inside a proposed change into the names a person knows them by, so a card
// reads "Ark Mechanical & Electrical Services Ltd", not "linked record (…ae7c)".
//
// collectIds is pure. nameMap asks the database, always scoped to the organisation, and only for
// the ids that appear in the proposals being shown; an id it cannot place is simply left out and
// the card falls back to the short "linked record" wording.

import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { accounts, apItems, apSuppliers, apTaxRates, customers, dyeLots, formulas, processBatches, projects, taxCodes, workCentres } from "@/db/schema";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_IDS = 400;

/** Every uuid-looking string anywhere in a value (bodies are small; depth is bounded). */
export function collectIds(value: unknown, into: Set<string> = new Set(), depth = 0): Set<string> {
  if (depth > 6 || into.size >= MAX_IDS) return into;
  // A whole id, or the ids inside a route such as /api/production/batches/{id}/checks.
  if (typeof value === "string") { for (const id of value.startsWith("/api/") ? value.split("/") : [value]) if (UUID.test(id)) into.add(id.toLowerCase()); return into; }
  if (Array.isArray(value)) { for (const v of value) collectIds(v, into, depth + 1); return into; }
  if (value && typeof value === "object") for (const v of Object.values(value as Record<string, unknown>)) collectIds(v, into, depth + 1);
  return into;
}

export async function nameMap(orgId: string, ids: Iterable<string>): Promise<Record<string, string>> {
  const list = [...ids].slice(0, MAX_IDS);
  if (list.length === 0) return {};
  const out: Record<string, string> = {};
  const safe = async (run: () => Promise<{ id: string; label: string | null }[]>) => {
    try { for (const r of await run()) if (r.label) out[r.id.toLowerCase()] = r.label; } catch { /* a missing name only costs a friendlier label */ }
  };
  await Promise.all([
    safe(() => db.select({ id: customers.id, label: customers.name }).from(customers).where(and(eq(customers.orgId, orgId), inArray(customers.id, list)))),
    safe(() => db.select({ id: apSuppliers.id, label: apSuppliers.name }).from(apSuppliers).where(and(eq(apSuppliers.orgId, orgId), inArray(apSuppliers.id, list)))),
    safe(() => db.select({ id: accounts.id, label: accounts.name }).from(accounts).where(and(eq(accounts.orgId, orgId), inArray(accounts.id, list)))),
    safe(() => db.select({ id: apItems.id, label: apItems.name }).from(apItems).where(and(eq(apItems.orgId, orgId), inArray(apItems.id, list)))),
    safe(() => db.select({ id: apTaxRates.id, label: apTaxRates.name }).from(apTaxRates).where(and(eq(apTaxRates.orgId, orgId), inArray(apTaxRates.id, list)))),
    safe(() => db.select({ id: workCentres.id, label: workCentres.name }).from(workCentres).where(and(eq(workCentres.orgId, orgId), inArray(workCentres.id, list)))),
    safe(async () => (await db.select({ id: processBatches.id, no: processBatches.batchNo, lot: dyeLots.dyeLotNo }).from(processBatches).leftJoin(dyeLots, eq(dyeLots.id, processBatches.dyeLotId)).where(and(eq(processBatches.orgId, orgId), inArray(processBatches.id, list))))
      .map((b) => ({ id: b.id, label: `${b.no ?? "Batch"}${b.lot ? ` (dye lot ${b.lot})` : ""}` }))),
    safe(() => db.select({ id: dyeLots.id, label: dyeLots.dyeLotNo }).from(dyeLots).where(and(eq(dyeLots.orgId, orgId), inArray(dyeLots.id, list)))),
    safe(async () => (await db.select({ id: formulas.id, code: formulas.code, version: formulas.version, name: formulas.name }).from(formulas).where(and(eq(formulas.orgId, orgId), inArray(formulas.id, list))))
      .map((f) => ({ id: f.id, label: `${f.code} v${f.version}${f.name ? ` ${f.name}` : ""}` }))),
    safe(() => db.select({ id: taxCodes.id, label: taxCodes.name }).from(taxCodes).where(and(eq(taxCodes.orgId, orgId), inArray(taxCodes.id, list)))),
    safe(async () => (await db.select({ id: projects.id, code: projects.code, name: projects.name }).from(projects).where(and(eq(projects.orgId, orgId), inArray(projects.id, list))))
      .map((p) => ({ id: p.id, label: p.code ? `${p.code} · ${p.name}` : p.name }))),
  ]);
  return out;
}
