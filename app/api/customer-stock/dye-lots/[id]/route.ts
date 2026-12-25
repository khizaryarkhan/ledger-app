/**
 * GET    /api/customer-stock/dye-lots/[id] → the lot with its lines and batches, and flow: where the job stands and what is next
 * PATCH  /api/customer-stock/dye-lots/[id] → { dyeLotNo?, processes?, expectedDate?, labDip?, lines? (to add), lineRoute? }
 * DELETE /api/customer-stock/dye-lots/[id] → delete the lot (only before a batch starts)
 */

import { requireOrg, bad, canPostInventoryTxn } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { readJson, run } from "@/lib/formulas/route-helpers";
import { deleteDyeLot, dyeLotDetail, updateDyeLot } from "@/lib/dyeing/dye-lot-server";
import { jobFlowOf } from "@/lib/dyeing/job-flow-server";
import { setLineRoute } from "@/lib/dyeing/routes-server";

export const fetchCache = "force-no-store";
export const revalidate = 0;

type Ctx = { params: { id: string } };

async function gate(write: boolean) {
  const { error, orgId, role } = await requireOrg();
  if (error) return { error, orgId: "" };
  const { error: modErr } = await requireModule(orgId!, "customer_stock");
  if (modErr) return { error: modErr, orgId: "" };
  if (write && !canPostInventoryTxn(role)) return { error: bad("You don't have permission to change a dye lot", 403), orgId: "" };
  return { error: null, orgId: orgId! };
}

export async function GET(_req: Request, { params }: Ctx) {
  const { error, orgId } = await gate(false);
  if (error) return error;
  return run("dye lot", async () => {
    const [lot, flow] = await Promise.all([dyeLotDetail(orgId, params.id), jobFlowOf(orgId, params.id)]);
    return { ...lot, ...flow };
  });
}

export async function PATCH(req: Request, { params }: Ctx) {
  const { error, orgId } = await gate(true);
  if (error) return error;
  const body = await readJson(req);
  if (body?.lineRoute) return run("line route", () => setLineRoute(orgId, params.id, String(body.lineRoute.lotId), body.lineRoute.steps ?? null, body.lineRoute.finishes));
  return run("update dye lot", () => updateDyeLot(orgId, params.id, body));
}

export async function DELETE(_req: Request, { params }: Ctx) {
  const { error, orgId } = await gate(true);
  if (error) return error;
  return run("delete dye lot", () => deleteDyeLot(orgId, params.id));
}
