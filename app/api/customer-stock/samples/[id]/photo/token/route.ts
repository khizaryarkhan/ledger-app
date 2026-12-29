/**
 * POST /api/customer-stock/samples/[id]/photo/token → a short-lived token so the browser uploads a sample photo straight
 * to Blob storage (same pattern as document attachments). The sample row is written by POST ../photo afterwards.
 */

import { handleUpload, type HandleUploadBody } from "@vercel/blob/client";
import { NextResponse } from "next/server";
import { requireOrg, bad, canPostInventoryTxn } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { PHOTO_MAX_BYTES, PHOTO_TYPES } from "@/lib/dyeing/receipt-photo-server";
import { samplePhoto } from "@/lib/dyeing/samples-server";

export async function POST(request: Request, { params }: { params: { id: string } }) {
  const { error, orgId, role } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "customer_stock");
  if (modErr) return modErr;
  if (!canPostInventoryTxn(role)) return bad("You don't have permission to add a photo", 403);
  if (!process.env.BLOB_READ_WRITE_TOKEN) return bad("Photo uploads are not configured yet.", 503);
  if (!await samplePhoto(orgId!, params.id)) return bad("Sample not found", 404);
  const body = (await request.json()) as HandleUploadBody;
  try {
    return NextResponse.json(await handleUpload({
      body, request,
      onBeforeGenerateToken: async pathname => {
        if (!pathname.startsWith(`sample-photos/${params.id}/`)) throw new Error("Wrong upload path.");
        return { allowedContentTypes: PHOTO_TYPES, addRandomSuffix: true, maximumSizeInBytes: PHOTO_MAX_BYTES };
      },
      onUploadCompleted: async () => {},
    }));
  } catch (e) {
    return bad((e as Error).message);
  }
}
