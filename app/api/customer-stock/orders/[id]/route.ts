/**
 * GET   /api/customer-stock/orders/[id] → the order, with the stage of each dye lot made from it
 * PUT   /api/customer-stock/orders/[id] → change the whole order { ...order, updatedAt } (updatedAt = the version that was opened)
 * PATCH /api/customer-stock/orders/[id] → { status: Open | Closed | Cancelled } or { colourId, labDip, today }
 */

import { requireOrg, bad, canPostInventoryTxn } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { refusal } from "@/lib/dyeing/job-duties";
import { readJson, run } from "@/lib/formulas/route-helpers";
import { orderDetail, setLabDip, setOrderStatus, updateOrder } from "@/lib/dyeing/orders-server";
import { stagesOf } from "@/lib/dyeing/job-flow-server";

export const fetchCache = "force-no-store";
export const revalidate = 0;

type Ctx = { params: { id: string } };

async function gate(write: boolean) {
  const { error, orgId, role, job } = await requireOrg();
  if (error) return { error, orgId: "", job: null };
  const { error: modErr } = await requireModule(orgId!, "customer_stock");
  if (modErr) return { error: modErr, orgId: "", job: null };
  if (write && !canPostInventoryTxn(role)) return { error: bad("You don't have permission to change a customer order", 403), orgId: "", job: null };
  return { error: null, orgId: orgId!, job };
}

export async function GET(_req: Request, { params }: Ctx) {
  const { error, orgId } = await gate(false);
  if (error) return error;
  return run("customer order", async () => {
    const order = await orderDetail(orgId, params.id);
    return { ...order, stages: await stagesOf(orgId, [...new Set(order.colours.flatMap(c => c.dyeLots.map(d => d.id)))]) };
  });
}

export async function PUT(req: Request, { params }: Ctx) {
  const { error, orgId } = await gate(true);
  if (error) return error;
  const body = await readJson(req);
  return run("change customer order", () => updateOrder(orgId, params.id, body));
}

export async function PATCH(req: Request, { params }: Ctx) {
  const { error, orgId, job } = await gate(true);
  if (error) return error;
  const body = await readJson(req);
  const notTheirs = refusal(job, body?.colourId ? "lab" : "order");
  if (notTheirs) return bad(notTheirs, 403);
  if (body?.colourId) return run("lab dip", () => setLabDip(orgId, params.id, body.colourId, body.labDip, body.today));
  return run("customer order status", () => setOrderStatus(orgId, params.id, body?.status));
}
