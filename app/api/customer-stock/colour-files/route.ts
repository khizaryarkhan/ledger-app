/** GET /api/customer-stock/colour-files?sample=<id> | ?dip=<id> | ?shade=<id> → the QTX file as it came, as a download */

import { requireOrg, bad } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { colourFile, type FileOwner } from "@/lib/dyeing/colour-files-server";

export const fetchCache = "force-no-store";
export const revalidate = 0;

export async function GET(req: Request) {
  const { error, orgId } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "customer_stock");
  if (modErr) return modErr;
  const q = new URL(req.url).searchParams, owner = (["sample", "dip", "shade"] as FileOwner[]).find(o => q.get(o));
  const file = owner ? await colourFile(orgId!, owner, q.get(owner)) : null;
  if (!file) return bad("No colour file is kept here", 404);
  const plain = file.name.replace(/[^\w.\- ]/g, "_");
  return new Response(file.content, { headers: {
    "Content-Type": "text/plain; charset=utf-8", "X-Content-Type-Options": "nosniff", "Cache-Control": "private, no-store",
    "Content-Disposition": `attachment; filename="${plain}"; filename*=UTF-8''${encodeURIComponent(file.name)}`,
  } });
}
