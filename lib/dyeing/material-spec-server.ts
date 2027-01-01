/**
 * Customer materials, the database half: create, complete, edit and retire. Rules are pure in material-spec.ts.
 * neon-http has no transactions: everything is checked first, then one statement writes; a unique index stops an exact repeat.
 */
import { db } from "@/db";
import { apItems, inventoryLots, materialListValues } from "@/db/schema";
import { and, asc, eq, sql } from "drizzle-orm";
import { nextDocNumber } from "@/lib/accounting/numbering";
import { itemNameTaken, duplicateNameMessage } from "@/lib/inventory/item-name";
import { itemHasStockHistory, itemReferences } from "@/lib/inventory/references";
import {
  BUILT_IN, LIST_KEYS, compareSpecs, lockViolation, normaliseAliases, normaliseListValue, parseSpec, specKey, specName,
  type ListKey, type Lists, type MaterialSpec,
} from "./material-spec";

export type Ref = { id: string; name: string; code: string | null };
export type Outcome =
  | { ok: true; id: string; name: string; code: string | null; notices: string[] }
  | { ok: false; status: number; error: string; existing?: Ref; similar?: Ref[] };

const fail = (error: string, status = 400, more: { existing?: Ref; similar?: Ref[] } = {}): Outcome => ({ ok: false, status, error, ...more });
const isUniqueViolation = (e: any) => e?.code === "23505" || /duplicate key/i.test(String(e?.message));
const ref = (r: { id: string; name: string; code: string | null }): Ref => ({ id: r.id, name: r.name, code: r.code });

export async function listsFor(orgId: string): Promise<Lists> {
  const rows = await db.select().from(materialListValues).where(eq(materialListValues.orgId, orgId)).orderBy(asc(materialListValues.createdAt));
  const out = Object.fromEntries(LIST_KEYS.map(k => [k, [...BUILT_IN[k]]])) as Lists;
  for (const r of rows) {
    const list = out[r.list as ListKey];
    if (list && !list.some(v => v.toLowerCase() === r.value.toLowerCase())) list.push(r.value);
  }
  return out;
}

export async function addListValue(orgId: string, list: unknown, raw: unknown): Promise<{ value: string } | { error: string }> {
  if (!LIST_KEYS.includes(list as ListKey)) return { error: "Unknown list." };
  const value = normaliseListValue(list as ListKey, raw);
  if (!value) return { error: list === "ribRatio" ? "Write a ratio as two numbers, such as 3x1." : "That value cannot be added." };
  const lists = await listsFor(orgId);
  const have = lists[list as ListKey].find(v => v.toLowerCase() === value.toLowerCase());
  if (have) return { value: have };
  try {
    await db.insert(materialListValues).values({ orgId, list: list as string, value });
  } catch (e) {
    if (!isUniqueViolation(e)) throw e;
  }
  return { value };
}

async function materials(orgId: string) {
  return db.select({ id: apItems.id, name: apItems.name, code: apItems.code, status: apItems.status, spec: apItems.materialSpec, aliases: apItems.materialAliases })
    .from(apItems).where(and(eq(apItems.orgId, orgId), eq(apItems.customerMaterial, true)));
}
type Row = Awaited<ReturnType<typeof materials>>[number];

/** The fabrics and trims in use, with how many lots came on each: what the form offers first, and what it warns is already on the list. */
export async function materialsKnown(orgId: string) {
  const [rows, lots] = await Promise.all([materials(orgId), db.select({ id: inventoryLots.itemId, n: sql<number>`count(*)::int` }).from(inventoryLots)
    .innerJoin(apItems, and(eq(apItems.id, inventoryLots.itemId), eq(apItems.customerMaterial, true))).where(eq(inventoryLots.orgId, orgId)).groupBy(inventoryLots.itemId)]);
  const uses = new Map(lots.map(l => [l.id, Number(l.n)]));
  return rows.filter(r => r.spec && r.status !== "Inactive").map(r => ({ id: r.id, name: r.name, code: r.code, spec: r.spec as MaterialSpec, uses: uses.get(r.id) ?? 0 }));
}

/** The exact repeat (blocks) and the look-alikes (warn) of `spec` among the other materials. */
function conflicts(all: Row[], spec: MaterialSpec, selfId: string | null) {
  let same: Row | null = null;
  const maybe: Row[] = [];
  for (const r of all) {
    if (r.id === selfId || !r.spec) continue;
    const verdict = compareSpecs(spec, r.spec as MaterialSpec);
    if (verdict === "same") same = r;
    else if (verdict === "maybe" && r.status !== "Inactive") maybe.push(r);
  }
  return { same, maybe };
}

/** Another material already answering to one of these names: worth saying, never a refusal. */
function aliasNotices(all: Row[], aliases: string[], selfId: string | null): string[] {
  return aliases.flatMap(a => {
    const hit = all.find(r => r.id !== selfId && [r.name, ...(r.aliases ?? [])].some(x => x.toLowerCase() === a.toLowerCase()));
    return hit ? [`"${a}" is also used by ${hit.code ? `${hit.code} ` : ""}${hit.name}.`] : [];
  });
}

const sameRefusal = (r: Row) => fail(
  `This material already exists: ${r.code ? `${r.code} ` : ""}${r.name}${r.status === "Inactive" ? " (Inactive; make it Active instead)" : ""}.`, 409, { existing: ref(r) });

export async function createMaterial(orgId: string, body: any): Promise<Outcome> {
  const parsed = parseSpec(body?.spec, await listsFor(orgId));
  if ("error" in parsed) return fail(parsed.error);
  const spec = parsed.spec;
  const all = await materials(orgId);
  const { same, maybe } = conflicts(all, spec, null);
  if (same) return sameRefusal(same);
  if (maybe.length && body?.confirmSimilar !== true) return fail("A similar material already exists.", 409, { similar: maybe.map(ref) });
  const name = specName(spec);
  if (await itemNameTaken(orgId, name)) return fail(duplicateNameMessage(name), 409);
  const aliases = normaliseAliases(body?.aliases);
  const code = await nextDocNumber(orgId, spec.type === "trim" ? "TrimMaterial" : "FabricMaterial");
  try {
    // Never yours to trade: a stocked raw-material kind (so lots work), bought and sold switched off.
    const [row] = await db.insert(apItems).values({
      orgId, source: "native", name, code, customerMaterial: true, productType: "RawMaterial", itemType: "Inventory",
      baseUom: "kg", lotTracked: true, canBeSold: false, canBePurchased: false, status: "Active",
      materialSpec: spec, materialSpecKey: specKey(spec), materialAliases: aliases,
    } as any).returning();
    return { ok: true, id: row.id, name, code, notices: aliasNotices(all, aliases, row.id) };
  } catch (e) {
    if (isUniqueViolation(e)) return fail("This material was just created by someone else.", 409);
    throw e;
  }
}

/** Edit picks, aliases or status; or complete a material that was typed before picks existed. */
export async function updateMaterial(orgId: string, id: string, body: any): Promise<Outcome> {
  const [item] = await db.select().from(apItems).where(and(eq(apItems.id, id), eq(apItems.orgId, orgId))).limit(1);
  if (!item || !item.customerMaterial) return fail("Customer material not found.", 404);
  const all = await materials(orgId);
  const set: Record<string, any> = { updatedAt: new Date() };
  const prev = (item.materialSpec ?? null) as MaterialSpec | null;
  let aliases = body?.aliases !== undefined ? normaliseAliases(body.aliases) : (item.materialAliases ?? []);
  let name = item.name;
  let code = item.code;

  if (body?.spec !== undefined) {
    const parsed = parseSpec(body.spec, await listsFor(orgId));
    if ("error" in parsed) return fail(parsed.error);
    const spec = parsed.spec;
    const changed = !prev || specKey(prev) !== specKey(spec);
    if (changed) {
      // What is filled stays once anything points at the material (stock, formulas, rates, documents).
      if (prev && (await itemReferences(orgId, id)).length) {
        const why = lockViolation(prev, spec);
        if (why) return fail(why, 409);
      }
      const { same, maybe } = conflicts(all, spec, id);
      if (same) return sameRefusal(same);
      if (maybe.length && body?.confirmSimilar !== true) return fail("A similar material already exists.", 409, { similar: maybe.map(ref) });
      name = specName(spec);
      if (await itemNameTaken(orgId, name, id)) return fail(duplicateNameMessage(name), 409);
      set.name = name;
      set.materialSpec = spec;
      set.materialSpecKey = specKey(spec);
      if (!prev) {
        // Completing a typed one: the old name (and typed code) stay findable.
        aliases = normaliseAliases([...aliases, item.name !== name ? item.name : "", item.code ?? ""]);
        code = await nextDocNumber(orgId, spec.type === "trim" ? "TrimMaterial" : "FabricMaterial");
        set.code = code;
        if (!(await itemHasStockHistory(orgId, id))) set.baseUom = "kg";
      }
    }
  }
  if (body?.aliases !== undefined || set.name) set.materialAliases = aliases;
  if (body?.status !== undefined) {
    if (body.status !== "Active" && body.status !== "Inactive") return fail("Status is Active or Inactive.");
    set.status = body.status;
  }
  try {
    await db.update(apItems).set(set).where(and(eq(apItems.id, id), eq(apItems.orgId, orgId)));
  } catch (e) {
    if (isUniqueViolation(e)) return fail("Another material with these details was just saved.", 409);
    throw e;
  }
  return { ok: true, id, name, code, notices: body?.aliases !== undefined ? aliasNotices(all, aliases, id) : [] };
}

/** Two typed records turned out to be one cloth: switch this one off and let the other answer to its name. Stock stays where it is. */
export async function retireInto(orgId: string, id: string, survivorId: string): Promise<Outcome> {
  const all = await materials(orgId);
  const old = all.find(r => r.id === id);
  const survivor = all.find(r => r.id === survivorId);
  if (!old || !survivor) return fail("Customer material not found.", 404);
  if (old.spec) return fail("Only a material with details missing can be merged into another.", 409);
  if (!survivor.spec || survivor.status === "Inactive") return fail("Pick an active material that has its details.", 409);
  const aliases = normaliseAliases([...(survivor.aliases ?? []), old.name, ...(old.aliases ?? []), old.code ?? ""]);
  await db.update(apItems).set({ materialAliases: aliases, updatedAt: new Date() }).where(and(eq(apItems.id, survivorId), eq(apItems.orgId, orgId)));
  await db.update(apItems).set({ status: "Inactive", updatedAt: new Date() }).where(and(eq(apItems.id, id), eq(apItems.orgId, orgId)));
  return { ok: true, id: survivor.id, name: survivor.name, code: survivor.code, notices: [] };
}
