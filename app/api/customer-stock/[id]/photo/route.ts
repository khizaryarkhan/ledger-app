/**
 * GET  /api/customer-stock/[id]/photo → the gate pass photo, proxied so the storage URL never reaches the browser
 * POST /api/customer-stock/[id]/photo { blobUrl, filename, contentType } → record the uploaded photo
 */

import { requireOrg, bad, canPostInventoryTxn } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { readJson, run } from "@/lib/formulas/route-helpers";
import { receiptOf, savePhoto } from "@/lib/dyeing/receipt-photo-server";

export const fetchCache = "force-no-store";
export const revalidate = 0;

export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const { error, orgId } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "customer_stock");
  if (modErr) return modErr;
  const receipt = await receiptOf(orgId!, params.id);
  if (!receipt?.photoUrl) return bad("No photo on this receipt", 404);
  const upstream = await fetch(receipt.photoUrl);
  if (!upstream.ok || !upstream.body) return bad("Could not retrieve the photo", 502);
  return new Response(upstream.body, {
    headers: {
      "Content-Type": receipt.photoType || "application/octet-stream",
      "Content-Disposition": `inline; filename="${(receipt.photoName ?? "gate-pass").replace(/[^\w. -]/g, "_")}"`,
      "Cache-Control": "private, max-age=0, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

export async function POST(req: Request, { params }: { params: { id: string } }) {
  const { error, orgId, role } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "customer_stock");
  if (modErr) return modErr;
  if (!canPostInventoryTxn(role)) return bad("You don't have permission to add a photo", 403);
  const body = await readJson(req);
  return run("receipt photo", () => savePhoto(orgId!, params.id, body));
}
