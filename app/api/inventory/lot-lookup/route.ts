/**
 * GET /api/inventory/lot-lookup?code=<scanned text> → the lot(s) a scanned barcode names.
 * The internal lot number is unique, so it answers with one lot; a supplier's batch or a customer's own lot number may name
 * several, and the caller chooses. Read-only.
 */

import { requireOrg, ok, bad } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { lookupLot } from "@/lib/inventory/lot-labels-server";
import { normaliseScan } from "@/lib/inventory/lot-labels";

export async function GET(req: Request) {
  const { error, orgId } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "manufacturing");
  if (modErr) return modErr;
  const code = normaliseScan(new URL(req.url).searchParams.get("code") ?? "");
  if (!code) return bad("Scan or type a lot number.");
  return ok(await lookupLot(orgId!, code));
}
