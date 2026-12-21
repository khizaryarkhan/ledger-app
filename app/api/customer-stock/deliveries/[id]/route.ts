/**
 * GET    /api/customer-stock/deliveries/[id] → the delivery note: lots (ours and the customer's), loads, out, freed, loss, checks
 * DELETE /api/customer-stock/deliveries/[id] → void it: quantity and placements go back. Refused once the delivery is invoiced.
 */

import { requireOrg, bad, canPostInventoryTxn } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { deliveryNote, voidDelivery } from "@/lib/dyeing/delivery-server";
import { invoiceNumbers } from "@/lib/accounting/delivery-invoice";
import { run } from "@/lib/formulas/route-helpers";

export const fetchCache = "force-no-store";
export const revalidate = 0;

export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const { error, orgId } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "customer_stock");
  if (modErr) return modErr;
  return run("delivery note", async () => {
    const note = await deliveryNote(orgId!, params.id);
    const nos = await invoiceNumbers(orgId!, note.lines.map(l => l.invoiceEntryId));
    return { ...note, lines: note.lines.map(l => ({ ...l, invoice: l.invoiceEntryId ? nos.get(l.invoiceEntryId) ?? null : null })) };
  });
}

export async function DELETE(_req: Request, { params }: { params: { id: string } }) {
  const { error, orgId, role } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "customer_stock");
  if (modErr) return modErr;
  if (!canPostInventoryTxn(role)) return bad("You don't have permission to void deliveries", 403);
  return run("void delivery", () => voidDelivery(orgId!, params.id));
}
