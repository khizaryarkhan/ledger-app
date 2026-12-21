/**
 * POST /api/production/batches/suggest  → how a set of lots would split on a machine { lotIds, workCentreId? }
 *
 * Read-only: nothing is saved. The planner edits the suggestion and then POSTs /api/production/batches.
 */

import { requireOrg, ok, bad } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { LedgerValidationError } from "@/lib/ledger";
import { suggestLoads } from "@/lib/dyeing/batches-server";

export async function POST(req: Request) {
  const { error, orgId } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "manufacturing");
  if (modErr) return modErr;
  const body = await req.json().catch(() => ({}));
  try {
    return ok(await suggestLoads(orgId!, { lotIds: Array.isArray(body?.lotIds) ? body.lotIds : [], workCentreId: body?.workCentreId ?? null, mode: typeof body?.mode === "string" ? body.mode : null }));
  } catch (e: any) {
    if (e instanceof LedgerValidationError) return bad(e.message);
    console.error("[batches] suggest failed:", e);
    return bad("Failed to work out the split", 500);
  }
}
