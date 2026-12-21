/**
 * GET /api/inventory/lot-labels?receiptId=<id>  or  ?lotIds=<id>,<id>…
 * → what the printable lot labels need: per lot its internal number (the barcode), item, quantity, supplier batch, expiry.
 * Read-only: no lot number is allocated here, the numbers already exist.
 */

import { requireOrg, ok, bad } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { labelLotsByIds, labelLotsByReceipt } from "@/lib/inventory/lot-labels-server";

export async function GET(req: Request) {
  const { error, orgId } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "manufacturing");
  if (modErr) return modErr;
  const sp = new URL(req.url).searchParams;
  const receiptId = sp.get("receiptId")?.trim();
  if (receiptId) {
    const r = await labelLotsByReceipt(orgId!, receiptId);
    if (!r) return bad("Receipt not found.", 404);
    return ok({ title: r.receiptNo ? `Receipt ${r.receiptNo}` : "Receipt", lots: r.lots });
  }
  const ids = (sp.get("lotIds") ?? "").split(",").map(s => s.trim()).filter(Boolean);
  if (!ids.length) return bad("Pass ?receiptId=<id> or ?lotIds=<id>,<id>");
  const lots = await labelLotsByIds(orgId!, ids);
  if (!lots.length) return bad("No matching lots.", 404);
  return ok({ title: lots.length === 1 ? `Lot ${lots[0].lotNo ?? ""}`.trim() : `${lots.length} lots`, lots });
}
