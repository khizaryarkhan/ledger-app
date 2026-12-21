/**
 * GET  /api/customer-stock/deliveries?partyId=  → deliveries handed back to customers (with whether each is invoiced)
 * POST /api/customer-stock/deliveries           → { partyId, date, ref?, note?, lines: [{ batchId, lotId, qty }] }
 *
 * Goods a customer owns, handed back after processing: quantity and lot number ONLY. Nothing here posts a journal entry, a cost
 * or a stock value, and Shipping is untouched. Module `customer_stock` is enforced by requireOrg() through API_OWNERS.
 * Delivering is a floor operation (same permission as receiving).
 */

import { requireOrg, bad, canPostInventoryTxn } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { listDeliveries, postDelivery } from "@/lib/dyeing/delivery-server";
import { invoiceNumbers } from "@/lib/accounting/delivery-invoice";
import { readJson, run } from "@/lib/formulas/route-helpers";

export const fetchCache = "force-no-store";
export const revalidate = 0;

export async function GET(req: Request) {
  const { error, orgId } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "customer_stock");
  if (modErr) return modErr;
  const partyId = new URL(req.url).searchParams.get("partyId");
  return run("list deliveries", async () => {
    const rows = await listDeliveries(orgId!, { partyId });
    const nos = await invoiceNumbers(orgId!, rows.map(r => r.invoiceEntryId));
    return rows.map(r => ({ ...r, invoiceNo: r.invoiceEntryId ? nos.get(r.invoiceEntryId) ?? null : null }));
  });
}

export async function POST(req: Request) {
  const { error, orgId, role, session } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "customer_stock");
  if (modErr) return modErr;
  if (!canPostInventoryTxn(role)) return bad("You don't have permission to deliver stock", 403);
  const body = await readJson(req);
  return run("post delivery", () => postDelivery(orgId!, body, (session?.user as any)?.id ?? null));
}
