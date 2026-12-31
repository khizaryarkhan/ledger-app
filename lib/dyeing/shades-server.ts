/**
 * Shade records, database half (rules are pure, in shades.ts). The unique index on (customer, name without
 * capitals or spaces) is the real guard against a repeat.
 */

import { db } from "@/db";
import { and, asc, eq } from "drizzle-orm";
import { parties, shades } from "@/db/schema";
import { LedgerValidationError } from "@/lib/ledger";
import { nearShades, parseShadeList, readShade, shadeError, shadeKey, type Shade } from "@/lib/dyeing/shades";

const fail = (m: string): never => { throw new LedgerValidationError(m); };
const isUuid = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);

export async function requireExporter(orgId: string, partyId: unknown): Promise<string> {
  if (!isUuid(partyId)) fail("Choose the customer.");
  const [p] = await db.select({ id: parties.id }).from(parties)
    .where(and(eq(parties.id, partyId as string), eq(parties.orgId, orgId), eq(parties.partyType, "customer"))).limit(1);
  if (!p) fail("That customer was not found.");
  return p!.id;
}

export async function listShades(orgId: string, partyId: string) {
  if (!isUuid(partyId)) return [];
  return db.select().from(shades).where(and(eq(shades.orgId, orgId), eq(shades.partyId, partyId))).orderBy(asc(shades.name));
}

const insert = (orgId: string, partyId: string, s: Shade, actorId: string | null) =>
  db.insert(shades).values({ orgId, partyId, name: s.name, nameKey: shadeKey(s.name), depth: s.depth, colour: s.colour,
    pantoneCode: s.pantoneCode, pantoneSuffix: s.pantoneSuffix, matchAgainst: s.matchAgainst, colorRef: s.colorRef, lightSource: s.lightSource, createdBy: actorId })
    .onConflictDoNothing().returning();

/** `similar` comes back instead of a record when the name is close to another and `confirmSimilar` is not set. */
export async function createShade(orgId: string, body: Record<string, unknown>, actorId: string | null) {
  const partyId = await requireExporter(orgId, body.partyId);
  const s = readShade(body);
  const why = shadeError(s);
  if (why) fail(why);
  const all = await listShades(orgId, partyId);
  const same = all.find(x => x.nameKey === shadeKey(s.name));
  if (same) fail(`This customer already has a colour called ${same.name}.`);
  const similar = nearShades(s.name, all);
  if (similar.length && body.confirmSimilar !== true) return { shade: null, similar: similar.map(x => x.name) };
  const [row] = await insert(orgId, partyId, s, actorId);
  if (!row) fail(`This customer already has a colour called ${s.name}.`);
  return { shade: row, similar: [] as string[] };
}

/** Correct a shade's colour, depth or light. Its name is its identity and stays. Invoices already made keep what they charged. */
export async function updateShade(orgId: string, id: string, body: Record<string, unknown>) {
  const [cur] = isUuid(id) ? await db.select().from(shades).where(and(eq(shades.id, id), eq(shades.orgId, orgId))).limit(1) : [];
  if (!cur) return fail("That colour was not found.");
  const s = readShade({ ...cur, ...("colour" in body ? { colour: body.colour } : {}), ...("depth" in body ? { depth: body.depth } : {}), ...("lightSource" in body ? { lightSource: body.lightSource } : {}) });
  const why = shadeError(s);
  if (why) fail(why);
  await db.update(shades).set({ colour: s.colour, depth: s.depth, lightSource: s.lightSource }).where(and(eq(shades.id, id), eq(shades.orgId, orgId)));
  return { id, colour: s.colour, depth: s.depth, lightSource: s.lightSource };
}

/** Preview, then save (commit) the rows that can be added. Nothing is guessed. */
export async function importShades(orgId: string, body: Record<string, unknown>, actorId: string | null) {
  const partyId = await requireExporter(orgId, body.partyId);
  const { rows, problems } = parseShadeList(String(body.text ?? "").slice(0, 100000));
  const all = await listShades(orgId, partyId);
  const preview = rows.map(r => {
    const exists = all.some(x => x.nameKey === shadeKey(r.shade.name));
    return { line: r.line, ...r.shade, status: exists ? "exists" as const : "new" as const, similar: exists ? [] : nearShades(r.shade.name, all).map(x => x.name) };
  });
  let added = 0;
  if (body.commit === true) {
    for (const r of rows) {
      if (all.some(x => x.nameKey === shadeKey(r.shade.name))) continue;
      added += (await insert(orgId, partyId, r.shade, actorId)).length;
    }
  }
  return { rows: preview, problems, added };
}
