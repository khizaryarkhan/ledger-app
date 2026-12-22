/**
 * GET  /api/production/batches  → machine loads with their lots   ?status= &workCentreId= &lotId=
 * POST /api/production/batches  → plan loads for lots { lotIds, loads: [{ workCentreId, qty, plannedStart?, note? }], moId? }
 *
 * A load plans a quantity on a machine; it moves no stock and posts nothing. Planning is a floor/planner
 * operation, so it uses the same permission as receiving and transfers. Module ownership of /api/production
 * (manufacturing) is enforced centrally by requireOrg() through API_OWNERS.
 */

import { requireOrg, ok, bad, canPostInventoryTxn } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { LedgerValidationError } from "@/lib/ledger";
import { createLoads, listLoads, type CreateLoadsInput } from "@/lib/dyeing/batches-server";

export const fetchCache = "force-no-store";
export const revalidate = 0;

export async function GET(req: Request) {
  const { error, orgId } = await requireOrg({ allowFloor: true });
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "manufacturing");
  if (modErr) return modErr;
  const url = new URL(req.url);
  return ok(await listLoads(orgId!, {
    status: url.searchParams.get("status"), workCentreId: url.searchParams.get("workCentreId"), lotId: url.searchParams.get("lotId"),
  }));
}

export async function POST(req: Request) {
  const { error, orgId, role, session } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "manufacturing");
  if (modErr) return modErr;
  if (!canPostInventoryTxn(role)) return bad("You don't have permission to plan batches", 403);
  const body = (await req.json().catch(() => ({}))) as CreateLoadsInput;
  try {
    return ok(await createLoads(orgId!, body, (session?.user as any)?.id ?? null));
  } catch (e: any) {
    if (e instanceof LedgerValidationError) return bad(e.message);
    console.error("[batches] plan failed:", e);
    return bad("Failed to plan the batches", 500);
  }
}
