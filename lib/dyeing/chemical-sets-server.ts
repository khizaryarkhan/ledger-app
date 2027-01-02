/** Standard chemical sets, database half (rules are pure, in chemical-sets.ts). A set only fills in a form: changing one never touches a lab dip or formula. */

import { db } from "@/db";
import { and, asc, eq } from "drizzle-orm";
import { apItems, chemicalSets } from "@/db/schema";
import { LedgerValidationError } from "@/lib/ledger";
import { checkItems } from "@/lib/formulas/formula-server";
import { readSet, type ChemicalSet } from "@/lib/dyeing/chemical-sets";

const fail = (m: string): never => { throw new LedgerValidationError(m); };
const isUuid = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const shape = (s: typeof chemicalSets.$inferSelect): ChemicalSet => ({ id: s.id, name: s.name, process: s.process, ratio: s.ratio === null ? null : Number(s.ratio), limits: s.limits, lines: s.lines });

export async function listSets(orgId: string): Promise<ChemicalSet[]> {
  return (await db.select().from(chemicalSets).where(eq(chemicalSets.orgId, orgId)).orderBy(asc(chemicalSets.name))).map(shape);
}

/** Adds one, or replaces the one named by `id`. */
export async function saveSet(orgId: string, id: string | null, raw: Record<string, any>, actorId: string | null): Promise<ChemicalSet> {
  const read = readSet(raw);
  if ("error" in read) return fail(read.error);
  const { ratio, ...rest } = read.set;
  await checkItems(orgId, rest.lines.map(l => l.itemId));
  const values = { ...rest, ratio: ratio === null ? null : String(ratio) };
  try {
    const [row] = id === null ? await db.insert(chemicalSets).values({ orgId, ...values, createdBy: actorId }).returning()
      : isUuid(id) ? await db.update(chemicalSets).set({ ...values, updatedAt: new Date() }).where(and(eq(chemicalSets.orgId, orgId), eq(chemicalSets.id, id))).returning() : [];
    return row ? shape(row) : fail("That set was not found.");
  } catch (e: any) {
    if (String(e?.code ?? e?.cause?.code ?? "") === "23505") fail(`You already have a set named ${rest.name}.`);
    throw e;
  }
}

/** What the lab makes one dye's bottle up at. Lab dips already saved keep the strength they were made with. */
export async function saveStrength(orgId: string, itemId: unknown, pct: unknown) {
  const value = pct === null || pct === undefined || pct === "" ? null : Number(pct);
  if (value !== null && !(value >= 0 && value <= 100)) fail("The strength is a percentage up to 100.");
  const done = isUuid(itemId) ? await db.update(apItems).set({ labStrength: value === null ? null : String(value) })
    .where(and(eq(apItems.orgId, orgId), eq(apItems.id, itemId), eq(apItems.customerMaterial, false))).returning({ id: apItems.id }) : [];
  return done.length ? { ok: true } : fail("That dye was not found.");
}

export async function removeSet(orgId: string, id: string) {
  const done = isUuid(id) ? await db.delete(chemicalSets).where(and(eq(chemicalSets.orgId, orgId), eq(chemicalSets.id, id))).returning({ id: chemicalSets.id }) : [];
  return done.length ? { ok: true } : fail("That set was not found.");
}
