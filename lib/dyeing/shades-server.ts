/**
 * Shade records, database half (rules are pure, in shades.ts). The unique index on (customer, name without
 * capitals or spaces) is the real guard against a repeat.
 */

import { db } from "@/db";
import { randomUUID } from "crypto";
import { and, asc, eq } from "drizzle-orm";
import { parties, shades } from "@/db/schema";
import { LedgerValidationError } from "@/lib/ledger";
import { readingIn, type SwatchReading } from "@/lib/dyeing/colour-reading";
import { fileNames, keepFile } from "@/lib/dyeing/colour-files-server";
import { readPhoto, removeOldPhoto } from "@/lib/dyeing/receipt-photo-server";
import { nearShades, parseShadeList, readShade, sameNumber, shadeError, shadeKey, type Shade } from "@/lib/dyeing/shades";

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
  const rows = await db.select().from(shades).where(and(eq(shades.orgId, orgId), eq(shades.partyId, partyId))).orderBy(asc(shades.name));
  const files = await fileNames(orgId, "shade", rows.filter(r => r.reading).map(r => r.id));
  return rows.map(r => ({ ...shown(r), colourFile: files.get(r.id) ?? null }));
}
/** A colour as a screen may have it: where its photo is stored and the curve of its reading stay on the server. */
const shown = ({ photoUrl, photoType, reading, ...s }: typeof shades.$inferSelect) => ({ ...s, readingName: (reading as SwatchReading | null)?.name ?? null });
function fileIn(body: Record<string, unknown>): SwatchReading | null {
  const got = readingIn(body.qtx as Parameters<typeof readingIn>[0]);
  return got && "error" in got ? fail(got.error) : got as SwatchReading | null;
}

const qtxOf = (body: Record<string, unknown>) => body.qtx as { text: string; fileName?: unknown };
const insert = (orgId: string, partyId: string, s: Shade, actorId: string | null, reading: SwatchReading | null = null, id: string = randomUUID()) =>
  db.insert(shades).values({ id, orgId, partyId, ...s, nameKey: shadeKey(s.name), reading, createdBy: actorId })
    .onConflictDoNothing().returning();

/** `similar` (a name close to another) or `same` (a number already on the list) comes back instead of a record until `confirmSimilar` is set. */
export async function createShade(orgId: string, body: Record<string, unknown>, actorId: string | null) {
  const partyId = await requireExporter(orgId, body.partyId);
  const s = readShade(body);
  const why = shadeError(s);
  if (why) fail(why);
  const reading = fileIn(body), all = await listShades(orgId, partyId);
  const same = all.find(x => x.nameKey === shadeKey(s.name));
  if (same) fail(`This customer already has a colour called ${same.name}.`);
  const names = (list: { name: string }[]) => list.map(x => x.name), sameNo = names(sameNumber(s, all)), similar = names(nearShades(s.name, all));
  if ((similar.length || sameNo.length) && body.confirmSimilar !== true) return { shade: null, similar, same: sameNo };
  const id = randomUUID(), add = insert(orgId, partyId, s, actorId, reading, id);
  // A name taken meanwhile adds no colour, and then the file finds nothing to belong to.
  const [row] = reading ? (await db.batch([add, keepFile(orgId, "shade", id, qtxOf(body).text, qtxOf(body).fileName, actorId)]))[0] : await add;
  if (!row) fail(`This customer already has a colour called ${s.name}.`);
  return { shade: shown(row), similar: [] as string[], same: [] as string[] };
}

/** Correct a colour, or add what was not known: its card letters, lights, file. Its name and number are its identity and stay. Invoices already made keep what they charged. */
const MAY_CHANGE = ["colour", "depth", "lightSource", "lightSource2", "fluorescent", "pantoneSuffix"] as const;
export async function updateShade(orgId: string, id: string, body: Record<string, unknown>, actorId: string | null = null) {
  const [cur] = isUuid(id) ? await db.select().from(shades).where(and(eq(shades.id, id), eq(shades.orgId, orgId))).limit(1) : [];
  if (!cur) return fail("That colour was not found.");
  const s = readShade({ ...cur, ...Object.fromEntries(MAY_CHANGE.filter(k => k in body).map(k => [k, body[k]])) });
  const why = shadeError(s);
  if (why) fail(why);
  const reading = fileIn(body);
  const change = db.update(shades).set({ ...Object.fromEntries(MAY_CHANGE.map(k => [k, s[k]])), ...(reading ? { reading } : {}) }).where(and(eq(shades.id, id), eq(shades.orgId, orgId))).returning();
  const [row] = reading ? (await db.batch([change, keepFile(orgId, "shade", id, qtxOf(body).text, qtxOf(body).fileName, actorId)]))[0] : await change;
  return shown(row);
}

export async function shadePhoto(orgId: string, id: string) {
  if (!isUuid(id)) return null;
  const [row] = await db.select({ photoUrl: shades.photoUrl, photoType: shades.photoType, photoName: shades.photoName }).from(shades).where(and(eq(shades.orgId, orgId), eq(shades.id, id))).limit(1);
  return row ?? null;
}
export async function saveShadePhoto(orgId: string, id: string, body: unknown) {
  const was = await shadePhoto(orgId, id);
  if (!was) return fail("That colour was not found.");
  const photo = readPhoto(body, `colour-photos/${id}`, "colour");
  await db.update(shades).set(photo).where(and(eq(shades.orgId, orgId), eq(shades.id, id)));
  await removeOldPhoto(was.photoUrl, photo.photoUrl);
  return { saved: true };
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
