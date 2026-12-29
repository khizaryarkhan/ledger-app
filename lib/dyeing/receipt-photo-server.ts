/** The photo of a gate pass: one per receipt, in Blob storage, reachable only through our own route. */

import { db } from "@/db";
import { and, eq } from "drizzle-orm";
import { del } from "@vercel/blob";
import { clientReceipts } from "@/db/schema";
import { LedgerValidationError } from "@/lib/ledger";

export const PHOTO_TYPES = ["image/png", "image/jpeg", "image/webp", "image/heic", "application/pdf"];
export const PHOTO_MAX_BYTES = 15 * 1024 * 1024;

const fail = (m: string): never => { throw new LedgerValidationError(m); };

export async function receiptOf(orgId: string, id: string) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return null;
  const [r] = await db.select().from(clientReceipts).where(and(eq(clientReceipts.id, id), eq(clientReceipts.orgId, orgId))).limit(1);
  return r ?? null;
}

/** The uploaded file a photo route may record: only in our own store, and under this record's own folder. */
export function readPhoto(body: any, folder: string, fallback: string) {
  const url = String(body?.blobUrl ?? "");
  if (!/^https:\/\/[a-z0-9-]+\.public\.blob\.vercel-storage\.com\//i.test(url) || !new URL(url).pathname.startsWith(`/${folder}/`)) fail("Invalid file reference.");
  const photoType = String(body?.contentType ?? "");
  if (!PHOTO_TYPES.includes(photoType)) fail("A photo is a picture or a PDF.");
  return { photoUrl: url, photoType, photoName: String(body?.filename ?? fallback).slice(0, 255) };
}

/** The file a new photo replaced is removed; a failure is logged, never shown: the new photo is already saved. */
export async function removeOldPhoto(old: string | null, now: string) {
  if (old && old !== now) await del(old).catch(e => console.error("[photo] old file not removed:", e));
}

/** The photo itself, proxied so its storage address never reaches the browser. Null when it cannot be fetched. */
export async function photoResponse(p: { photoUrl: string | null; photoType: string | null; photoName: string | null }, fallback: string) {
  const upstream = p.photoUrl ? await fetch(p.photoUrl) : null;
  if (!upstream?.ok || !upstream.body) return null;
  return new Response(upstream.body, {
    headers: {
      "Content-Type": p.photoType || "application/octet-stream",
      "Content-Disposition": `inline; filename="${(p.photoName ?? fallback).replace(/[^\w. -]/g, "_")}"`,
      "Cache-Control": "private, max-age=0, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

export async function savePhoto(orgId: string, id: string, body: any) {
  const receipt = await receiptOf(orgId, id);
  if (!receipt) fail("Receipt not found.");
  const photo = readPhoto(body, `receipt-photos/${id}`, "gate-pass");
  await db.update(clientReceipts).set(photo).where(and(eq(clientReceipts.id, id), eq(clientReceipts.orgId, orgId)));
  await removeOldPhoto(receipt!.photoUrl, photo.photoUrl);
  return { saved: true };
}
