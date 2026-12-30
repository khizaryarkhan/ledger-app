/**
 * GET  /api/customer-stock/rates  → the service rate rules (what a customer is charged for the work done on goods they own)
 * POST /api/customer-stock/rates  → { serviceItemId, rate, basis: "qty_out" | "qty_in", partyId?, goodsItemId?, colour?, depth?, process?, minCharge?, note? }
 *
 * Rules are price-list entries: changing or deleting one never changes an invoice already made. Writes are admin only (money
 * master data, like items). The billed item must be a non-stock service. Module `customer_stock` is enforced by requireOrg().
 */

import { requireOrg, bad } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { createRate, listRates } from "@/lib/dyeing/rates-server";
import { isAdminRole, readJson, run } from "@/lib/formulas/route-helpers";

export const fetchCache = "force-no-store";
export const revalidate = 0;

export async function GET() {
  const { error, orgId } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "customer_stock");
  if (modErr) return modErr;
  return run("list rates", () => listRates(orgId!));
}

export async function POST(req: Request) {
  const { error, orgId, role } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "customer_stock");
  if (modErr) return modErr;
  if (!isAdminRole(role)) return bad("Service rates are set by admins.", 403);
  const body = await readJson(req);
  return run("create rate", () => createRate(orgId!, body));
}
