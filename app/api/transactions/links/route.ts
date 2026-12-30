/** GET /api/transactions/links?type=&id= → all documents linked to (type,id). */

import { paperRefusal } from "@/lib/dyeing/job-duties";
import { requireOrg, ok, bad } from "@/lib/api";
import { linksFor } from "@/lib/accounting/links";

export async function GET(req: Request) {
  const { error, orgId, job } = await requireOrg();
  if (error) return error;
  const u = new URL(req.url);
  const type = u.searchParams.get("type");
  const id = u.searchParams.get("id");
  if (!type || !id) return bad("type and id are required");
  const notTheirs = paperRefusal(job, type === "PurchaseOrder");
  if (notTheirs) return bad(notTheirs, 403);
  return ok(await linksFor(orgId!, type, id));
}
