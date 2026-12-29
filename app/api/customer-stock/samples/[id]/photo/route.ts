/**
 * GET  /api/customer-stock/samples/[id]/photo → the photo, proxied so the storage URL never reaches the browser
 * POST /api/customer-stock/samples/[id]/photo { blobUrl, filename, contentType } → record the uploaded photo
 */

import { requireOrg, bad, canPostInventoryTxn } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { readJson, run } from "@/lib/formulas/route-helpers";
import { photoResponse } from "@/lib/dyeing/receipt-photo-server";
import { samplePhoto, saveSamplePhoto } from "@/lib/dyeing/samples-server";

export const fetchCache = "force-no-store";
export const revalidate = 0;

type Ctx = { params: { id: string } };

/** Everyone in the organisation reads; who may receive goods may also record. */
async function gate(write: boolean) {
  const { error, orgId, role, session } = await requireOrg();
  if (error) return { error, orgId: "", actor: null, name: null };
  const { error: modErr } = await requireModule(orgId!, "customer_stock");
  if (modErr) return { error: modErr, orgId: "", actor: null, name: null };
  if (write && !canPostInventoryTxn(role)) return { error: bad("You don't have permission to work on samples", 403), orgId: "", actor: null, name: null };
  return { error: null, orgId: orgId!, actor: (session?.user as { id?: string } | undefined)?.id ?? null, name: session?.user?.name ?? null };
}

export async function GET(_req: Request, { params }: Ctx) {
  const { error, orgId } = await gate(false);
  if (error) return error;
  const photo = await samplePhoto(orgId, params.id);
  if (!photo?.photoUrl) return bad("No photo on this sample", 404);
  return (await photoResponse(photo, "sample")) ?? bad("Could not retrieve the photo", 502);
}

export async function POST(req: Request, { params }: Ctx) {
  const { error, orgId } = await gate(true);
  if (error) return error;
  const body = await readJson(req);
  return run("sample photo", () => saveSamplePhoto(orgId, params.id, body));
}
