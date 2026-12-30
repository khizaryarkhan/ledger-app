/** POST /api/trade-documents/[kind]/[id]/convert → Estimate→Invoice / PO→Bill. */

import { adminOr } from "@/lib/dyeing/job-duties";
import { requireOrg, ok, bad } from "@/lib/api";
import { convertTradeDoc } from "@/lib/accounting/trade-documents";
import { LedgerValidationError } from "@/lib/ledger";

export async function POST(req: Request, { params }: { params: { kind: string; id: string } }) {
  const { error, orgId, role, session, job } = await requireOrg();
  if (error) return error;
  if (!adminOr(role, job, "bill")) return bad("Admins only", 403);
  const plan = await req.json().catch(() => ({}));
  try {
    return ok(await convertTradeDoc(orgId!, params.id, (session?.user as any)?.id ?? null, plan && Object.keys(plan).length ? plan : { full: true }));
  } catch (e: any) {
    if (e instanceof LedgerValidationError) return bad(e.message);
    console.error("[trade-documents] convert failed:", e);
    return bad("Failed to convert document", 500);
  }
}
