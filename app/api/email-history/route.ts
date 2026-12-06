import { requireOrg, ok } from "@/lib/api";
import { loadEmailHistory } from "@/lib/email-history-server";

/**
 * GET /api/email-history?days=90&job=<run id>
 * One row per email that went out (plus failed sends), with recipients,
 * reference, customer, project and invoices. Read-only, org-scoped, and narrowed
 * to a rep's own book for a rep.
 */
export async function GET(req: Request) {
  const { error, orgId, role, repId } = await requireOrg();
  if (error) return error;
  const url = new URL(req.url);
  const asked = Number(url.searchParams.get("days"));
  const days = Number.isFinite(asked) && asked > 0 ? Math.min(Math.floor(asked), 730) : 90;
  const job = url.searchParams.get("job");
  const jobId = job && /^[0-9a-f-]{36}$/i.test(job) ? job : null;
  return ok(await loadEmailHistory({ orgId: orgId!, role, repId, days, jobId }));
}
