/**
 * POST /api/inventory/merge-lots → merge several lots of one item and one owner into ONE new lot
 *
 * The mirror of /api/inventory/relot (one lot into many). Cost is the weighted average of what is taken and
 * expiry the earliest of the sources; nothing posts to the ledger. A floor operation, so canPostInventoryTxn.
 */

import { requireOrg, ok, bad, canPostInventoryTxn } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { LedgerValidationError } from "@/lib/ledger";
import { LocationError } from "@/lib/inventory/locations";
import { mergeLots, type MergeCommand } from "@/lib/dyeing/merge-server";

export async function POST(req: Request) {
  const { error, orgId, role, session } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "manufacturing");
  if (modErr) return modErr;
  if (!canPostInventoryTxn(role)) return bad("You don't have permission to merge lots", 403);

  const body = (await req.json().catch(() => ({}))) as MergeCommand;
  try {
    return ok(await mergeLots(orgId!, body, (session?.user as any)?.id ?? null));
  } catch (e: any) {
    if (e instanceof LedgerValidationError || e instanceof LocationError) return bad(e.message);
    console.error("[merge-lots] failed:", e);
    return bad("Failed to merge the lots", 500);
  }
}
