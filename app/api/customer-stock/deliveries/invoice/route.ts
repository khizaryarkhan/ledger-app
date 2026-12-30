/**
 * POST /api/customer-stock/deliveries/invoice  { deliveryIds, invoiceDate?, dueDate?, reference?, memo?, tax?, preview? }
 *
 * Bill the WORK done on delivered goods (a service, never the goods) through the ordinary Invoice engine. With `preview: true` it
 * returns exactly what would be posted (lines, total, anything that blocks it) and writes nothing: the same plan is used to post.
 * Admins only, like invoicing shipments. Module `customer_stock` is enforced by requireOrg().
 */

import { requireOrg, bad } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { invoiceFromDeliveries, planDeliveryInvoice } from "@/lib/accounting/delivery-invoice";
import { isAdminRole, readJson, run } from "@/lib/formulas/route-helpers";

export async function POST(req: Request) {
  const { error, orgId, role, session } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "customer_stock");
  if (modErr) return modErr;
  if (!isAdminRole(role)) return bad("Invoices are made by admins.", 403);
  const body = await readJson(req);
  if (body?.preview) return run("preview delivery invoice", () => planDeliveryInvoice(orgId!, body.deliveryIds, { choice: body.tax, date: body.invoiceDate }));
  return run("invoice deliveries", () => invoiceFromDeliveries(orgId!, body, (session?.user as any)?.id ?? null));
}
