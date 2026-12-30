/**
 * POST /api/customer-stock/deliveries/invoice  { deliveryIds, invoiceDate?, dueDate?, reference?, memo?, tax?, preview? }
 *
 * Bill the WORK done on delivered goods (a service, never the goods) through the ordinary Invoice engine. With `preview: true` it
 * returns exactly what would be posted (lines, total, anything that blocks it) and writes nothing: the same plan is used to post.
 * Admins and whoever keeps the books (canInvoiceWork, lib/roles.ts). Module `customer_stock` is enforced by requireOrg().
 */

import { requireOrg, bad } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { invoiceFromDeliveries, planDeliveryInvoice } from "@/lib/accounting/delivery-invoice";
import { readJson, run } from "@/lib/formulas/route-helpers";
import { canInvoiceWork } from "@/lib/roles";
import { memberRole } from "@/lib/roles-server";

export async function POST(req: Request) {
  const { error, orgId, role, session } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "customer_stock");
  if (modErr) return modErr;
  const userId = (session?.user as any)?.id ?? null;
  const custom = role === "company_user" && userId ? await memberRole(orgId!, userId) : null;
  if (!canInvoiceWork(role, custom)) return bad("Your role cannot create invoices. It needs to be able to edit Accounting.", 403);
  const body = await readJson(req);
  if (body?.preview) return run("preview delivery invoice", () => planDeliveryInvoice(orgId!, body.deliveryIds, { choice: body.tax, date: body.invoiceDate }));
  return run("invoice deliveries", () => invoiceFromDeliveries(orgId!, body, userId));
}
