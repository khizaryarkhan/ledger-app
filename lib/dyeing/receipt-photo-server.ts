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

export async function savePhoto(orgId: string, id: string, body: any) {
  const receipt = await receiptOf(orgId, id);
  if (!receipt) fail("Receipt not found.");
  const url = String(body?.blobUrl ?? "");
  // Only a file in our own store, under this receipt's own folder.
  if (!/^https:\/\/[a-z0-9-]+\.public\.blob\.vercel-storage\.com\//i.test(url) || !new URL(url).pathname.startsWith(`/receipt-photos/${id}/`)) {
    fail("Invalid file reference.");
  }
  const type = String(body?.contentType ?? "");
  if (!PHOTO_TYPES.includes(type)) fail("A photo is a picture or a PDF.");
  await db.update(clientReceipts).set({ photoUrl: url, photoType: type, photoName: String(body?.filename ?? "gate-pass").slice(0, 255) })
    .where(and(eq(clientReceipts.id, id), eq(clientReceipts.orgId, orgId)));
  if (receipt!.photoUrl && receipt!.photoUrl !== url) await del(receipt!.photoUrl).catch(e => console.error("[receipt-photo] old file not removed:", e));
  return { saved: true };
}
