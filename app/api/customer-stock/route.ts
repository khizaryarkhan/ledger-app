/**
 * GET  /api/customer-stock  → lots held for customers (+ recent receipts)      ?partyId= &includeEmpty=1
 * POST /api/customer-stock  → receive an exporter's gate pass (lib/dyeing/receiving.ts; no ledger entry, no cost)
 *
 * Receiving goods is a FLOOR operation (same permission as goods receipts and transfers). Nothing here posts
 * money: customer-owned goods are not our asset. Module `customer_stock` is enforced centrally by
 * requireOrg() through API_OWNERS (lib/modules.ts); it also needs the stock engine, hence Manufacturing.
 */

import { requireOrg, ok, bad, canPostInventoryTxn } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { LedgerValidationError } from "@/lib/ledger";
import { LocationError } from "@/lib/inventory/locations";
import { listClientReceipts, listOwnedStock } from "@/lib/dyeing/owned-stock-server";
import { receiveGatePass } from "@/lib/dyeing/receiving-server";
import type { GatePassInput } from "@/lib/dyeing/receiving";

export const fetchCache = "force-no-store";
export const revalidate = 0;

export async function GET(req: Request) {
  const { error, orgId } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "customer_stock");
  if (modErr) return modErr;
  const url = new URL(req.url);
  const [lots, receipts] = await Promise.all([
    listOwnedStock(orgId!, { partyId: url.searchParams.get("partyId"), includeEmpty: url.searchParams.get("includeEmpty") === "1" }),
    listClientReceipts(orgId!),
  ]);
  return ok({ lots, receipts });
}

export async function POST(req: Request) {
  const { error, orgId, role, session } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "customer_stock");
  if (modErr) return modErr;
  if (!canPostInventoryTxn(role)) return bad("You don't have permission to receive stock", 403);

  const body = (await req.json().catch(() => ({}))) as GatePassInput;
  try {
    return ok(await receiveGatePass(orgId!, body, (session?.user as any)?.id ?? null));
  } catch (e: any) {
    if (e instanceof LedgerValidationError || e instanceof LocationError) return bad(e.message);
    console.error("[customer-stock] receipt failed:", e);
    return bad("Failed to record the receipt", 500);
  }
}
