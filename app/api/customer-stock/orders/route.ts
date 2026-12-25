/**
 * GET  /api/customer-stock/orders → { orders } every customer order with its colours and how far each has got
 * POST /api/customer-stock/orders → create { partyId, customerRef?, orderDate, expectedDate?, note?, fabrics[], colours[] }
 * An order moves no stock and posts nothing (lib/dyeing/orders.ts).
 */

import { requireOrg, bad, canPostInventoryTxn } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { readJson, run } from "@/lib/formulas/route-helpers";
import { createOrder, listOrders } from "@/lib/dyeing/orders-server";

export const fetchCache = "force-no-store";
export const revalidate = 0;

export async function GET() {
  const { error, orgId } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "customer_stock");
  if (modErr) return modErr;
  return run("customer orders", async () => ({ orders: await listOrders(orgId!) }));
}

export async function POST(req: Request) {
  const { error, orgId, role, session } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "customer_stock");
  if (modErr) return modErr;
  if (!canPostInventoryTxn(role)) return bad("You don't have permission to enter a customer order", 403);
  const body = await readJson(req);
  return run("create customer order", () => createOrder(orgId!, body, (session?.user as { id?: string } | undefined)?.id ?? null));
}
