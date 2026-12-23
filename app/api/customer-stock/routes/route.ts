/**
 * GET /api/customer-stock/routes → the process routes (built-in ones until the organisation saves its own)
 * PUT /api/customer-stock/routes { routes: [{ name, process?, fabricType?, form?, lycra?, steps[] }] } → replace them (admin)
 */

import { requireOrg, bad } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { isAdminRole, readJson, run } from "@/lib/formulas/route-helpers";
import { listRoutes, saveRoutes } from "@/lib/dyeing/routes-server";

export const fetchCache = "force-no-store";
export const revalidate = 0;

export async function GET() {
  const { error, orgId } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "customer_stock");
  if (modErr) return modErr;
  return run("routes", () => listRoutes(orgId!));
}

export async function PUT(req: Request) {
  const { error, orgId, role } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "customer_stock");
  if (modErr) return modErr;
  if (!isAdminRole(role)) return bad("Routes are managed by admins.", 403);
  const body = await readJson(req);
  return run("save routes", () => saveRoutes(orgId!, body?.routes));
}
