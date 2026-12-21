/**
 * GET  /api/inventory/relot?lotId=  → the lots this lot came from and went to
 * POST /api/inventory/relot         → turn one lot into one or more internal lots, keeping the link
 *
 * Useful to any manufacturer that re-lots what it receives (a supplier's lot becomes internal lots) and to
 * owners of customer-held stock. It moves quantity between lots at the SAME unit cost: nothing posts to
 * the ledger. A floor operation, so canPostInventoryTxn, like transfers.
 */

import { requireOrg, ok, bad, canPostInventoryTxn } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { LedgerValidationError } from "@/lib/ledger";
import { LocationError } from "@/lib/inventory/locations";
import { lotLineage, relotLot, type RelotCommand } from "@/lib/dyeing/owned-stock-server";

export async function GET(req: Request) {
  const { error, orgId } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "manufacturing");
  if (modErr) return modErr;
  const lotId = new URL(req.url).searchParams.get("lotId");
  if (!lotId) return bad("lotId is required");
  return ok(await lotLineage(orgId!, lotId));
}

export async function POST(req: Request) {
  const { error, orgId, role, session } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "manufacturing");
  if (modErr) return modErr;
  if (!canPostInventoryTxn(role)) return bad("You don't have permission to convert lots", 403);

  const body = (await req.json().catch(() => ({}))) as RelotCommand;
  try {
    return ok(await relotLot(orgId!, body, (session?.user as any)?.id ?? null));
  } catch (e: any) {
    if (e instanceof LedgerValidationError || e instanceof LocationError) return bad(e.message);
    console.error("[relot] failed:", e);
    return bad("Failed to convert the lot", 500);
  }
}
