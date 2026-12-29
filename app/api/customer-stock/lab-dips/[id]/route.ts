/**
 * GET    /api/customer-stock/lab-dips/[id]?shadeId= → the dip and what its answer form needs
 * PATCH  /api/customer-stock/lab-dips/[id] { decision: Approved | Adjust | Rejected, decidedOn, saidBy?, reason?, note?, shadeId?, itemId?, covers?, bulkRatio? }
 * DELETE /api/customer-stock/lab-dips/[id] → a dip not sent yet
 */

import { requireOrg, bad, canPostInventoryTxn } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { readJson, run } from "@/lib/formulas/route-helpers";
import { logEvent } from "@/lib/audit";
import { answerDip, answerState, removeDip } from "@/lib/dyeing/lab-dips-server";

export const fetchCache = "force-no-store";
export const revalidate = 0;

type Ctx = { params: { id: string } };

/** Everyone in the organisation reads; who may receive goods may also record. */
async function gate(level: "read" | "write") {
  const { error, orgId, role, session } = await requireOrg();
  if (error) return { error, orgId: "", actor: null, name: null };
  const { error: modErr } = await requireModule(orgId!, "customer_stock");
  if (modErr) return { error: modErr, orgId: "", actor: null, name: null };
  if (level !== "read" && !canPostInventoryTxn(role)) return { error: bad("You don't have permission to work on samples", 403), orgId: "", actor: null, name: null };
  return { error: null, orgId: orgId!, actor: (session?.user as { id?: string } | undefined)?.id ?? null, name: session?.user?.name ?? null };
}

export async function GET(req: Request, { params }: Ctx) {
  const { error, orgId } = await gate("read");
  if (error) return error;
  return run("lab dip", () => answerState(orgId, params.id, new URL(req.url).searchParams.get("shadeId")));
}

export async function PATCH(req: Request, { params }: Ctx) {
  const { error, orgId, actor, name } = await gate("write");
  if (error) return error;
  const body = await readJson(req);
  return run("lab dip answer", async () => {
    const done = await answerDip(orgId, params.id, body, actor);
    if (done.approvalNo) await logEvent({ orgId, eventType: "colour_approved", actorId: actor, actorName: name, meta: { approvalNo: done.approvalNo, dipId: done.id, formula: done.formula, orders: done.orders, dyeLots: done.dyeLots } });
    return done;
  });
}

export async function DELETE(_req: Request, { params }: Ctx) {
  const { error, orgId } = await gate("write");
  if (error) return error;
  return run("remove lab dip", () => removeDip(orgId, params.id));
}
