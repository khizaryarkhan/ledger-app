/** The colour files as they came, database half. One per sample, lab dip or colour; written in the same db.batch as the reading taken from it. */

import { db } from "@/db";
import { and, eq, inArray, sql } from "drizzle-orm";
import { colourFiles } from "@/db/schema";

const isUuid = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
export type FileOwner = "sample" | "dip" | "shade";
const COLUMN = { sample: colourFiles.sampleId, dip: colourFiles.dipId, shade: colourFiles.shadeId } as const;
/** The record must be this organisation's, and a sample still open: the same guard as the change beside it. */
const HOLDS = {
  sample: (orgId: string, id: string) => sql`select 1 from dye_samples where id = ${id}::uuid and org_id = ${orgId}::uuid and status = 'Open'`,
  dip: (orgId: string, id: string) => sql`select 1 from lab_dips where id = ${id}::uuid and org_id = ${orgId}::uuid`,
  shade: (orgId: string, id: string) => sql`select 1 from shades where id = ${id}::uuid and org_id = ${orgId}::uuid`,
};
const COLUMN_SQL = { sample: sql.raw("sample_id"), dip: sql.raw("dip_id"), shade: sql.raw("shade_id") };

/** A statement for db.batch. Postgres takes no zero byte in text, which some instruments leave at the end of a file. */
export function keepFile(orgId: string, owner: FileOwner, id: string, text: string, rawName: unknown, actorId: string | null) {
  const name = String(rawName ?? "").replace(/[\u0000-\u001f]/g, "").trim().slice(0, 255) || "colour.qtx", col = COLUMN_SQL[owner];
  return db.execute(sql`insert into colour_files (org_id, ${col}, file_name, content, created_by)
    select ${orgId}::uuid, ${id}::uuid, ${name}::varchar, ${text.replace(/\u0000/g, "")}::text, ${actorId}::uuid where exists (${HOLDS[owner](orgId, id)})
    on conflict (${col}) do update set file_name = excluded.file_name, content = excluded.content, created_by = excluded.created_by, created_at = now()`);
}
export const dropFile = (orgId: string, owner: FileOwner, id: string) => db.delete(colourFiles).where(and(eq(colourFiles.orgId, orgId), eq(COLUMN[owner], id)));

/** Name of the file kept with each record. Older readings have none: their files were not kept. */
export async function fileNames(orgId: string, owner: FileOwner, ids: string[]): Promise<Map<string, string>> {
  if (!ids.length) return new Map();
  const rows = await db.select({ id: COLUMN[owner], name: colourFiles.fileName }).from(colourFiles).where(and(eq(colourFiles.orgId, orgId), inArray(COLUMN[owner], ids)));
  return new Map(rows.map(r => [r.id!, r.name]));
}
export async function colourFile(orgId: string, owner: FileOwner, id: string | null) {
  if (!isUuid(id)) return null;
  const [row] = await db.select({ name: colourFiles.fileName, content: colourFiles.content }).from(colourFiles).where(and(eq(colourFiles.orgId, orgId), eq(COLUMN[owner], id))).limit(1);
  return row ?? null;
}
