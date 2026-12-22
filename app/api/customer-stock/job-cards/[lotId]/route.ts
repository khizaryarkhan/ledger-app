/**
 * GET /api/customer-stock/job-cards/[lotId]  → one lot's job card with what the printed card shows
 * PUT /api/customer-stock/job-cards/[lotId]  → set or clear shade, wash, promised date and note
 *
 * Words and a date only: no stock moves and nothing posts. Module gating is by the /api/customer-stock prefix.
 */

import { requireOrg, ok, bad, canPostInventoryTxn } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { LedgerValidationError } from "@/lib/ledger";
import { jobCardFor, setJobCard } from "@/lib/dyeing/job-cards-server";

export const fetchCache = "force-no-store";
export const revalidate = 0;

export async function GET(_req: Request, { params }: { params: { lotId: string } }) {
  const { error, orgId } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "customer_stock");
  if (modErr) return modErr;
  try {
    return ok(await jobCardFor(orgId!, params.lotId));
  } catch (e: any) {
    if (e instanceof LedgerValidationError) return bad(e.message);
    console.error("[job-card] load failed:", e);
    return bad("Failed to load the job card", 500);
  }
}

export async function PUT(req: Request, { params }: { params: { lotId: string } }) {
  const { error, orgId, role, session } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "customer_stock");
  if (modErr) return modErr;
  if (!canPostInventoryTxn(role)) return bad("You don't have permission to change a job card", 403);
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  try {
    return ok(await setJobCard(orgId!, params.lotId, body, (session?.user as any)?.id ?? null));
  } catch (e: any) {
    if (e instanceof LedgerValidationError) return bad(e.message);
    console.error("[job-card] save failed:", e);
    return bad("Failed to save the job card", 500);
  }
}
