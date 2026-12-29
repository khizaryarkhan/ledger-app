/** PATCH /api/customer-stock/colour-approvals/[id] { covers: [itemId], today } → more fabrics under it, or { withdraw: true, reason, today } (admin) */

import { requireOrg, bad, canPostInventoryTxn } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { isAdminRole, readJson, run } from "@/lib/formulas/route-helpers";
import { logEvent } from "@/lib/audit";
import { coverFabrics, withdrawApproval } from "@/lib/dyeing/lab-dips-server";

type Ctx = { params: { id: string } };

/** Everyone in the organisation reads; who may receive goods may also record, and an admin may withdraw. */
async function gate(level: "read" | "write" | "admin") {
  const { error, orgId, role, session } = await requireOrg();
  if (error) return { error, orgId: "", actor: null, name: null };
  const { error: modErr } = await requireModule(orgId!, "customer_stock");
  if (modErr) return { error: modErr, orgId: "", actor: null, name: null };
  if (level !== "read" && !canPostInventoryTxn(role)) return { error: bad("You don't have permission to work on samples", 403), orgId: "", actor: null, name: null };
  if (level === "admin" && !isAdminRole(role)) return { error: bad("Only an admin can withdraw an approval", 403), orgId: "", actor: null, name: null };
  return { error: null, orgId: orgId!, actor: (session?.user as { id?: string } | undefined)?.id ?? null, name: session?.user?.name ?? null };
}

export async function PATCH(req: Request, { params }: Ctx) {
  const body = await readJson(req);
  const withdraw = body?.withdraw === true;
  const { error, orgId, actor, name } = await gate(withdraw ? "admin" : "write");
  if (error) return error;
  const by = { orgId, actorId: actor, actorName: name };
  if (withdraw) return run("withdraw approval", async () => {
    const done = await withdrawApproval(orgId, params.id, body);
    await logEvent({ ...by, eventType: "colour_approval_withdrawn", meta: { approvalNo: done.approvalNo, reason: done.reason } });
    return done;
  });
  return run("cover fabrics", async () => {
    const done = await coverFabrics(orgId, params.id, body);
    await logEvent({ ...by, eventType: "colour_approval_covered", meta: { approvalNo: done.approvalNo, fabrics: done.fabrics, orders: done.orders, dyeLots: done.dyeLots } });
    return done;
  });
}
