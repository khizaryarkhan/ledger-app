/** GET /api/customer-stock/setup → how far this dye house is set up, counted from its own records. Admins: they do the setting up. */
import { requireOrg, ok, bad } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { isAdminRole } from "@/lib/formulas/route-helpers";
import { setupFacts } from "@/lib/dyeing/setup-server";

// Counted again after every step; Next would otherwise answer from its cache of the database's own fetch.
export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";

export async function GET() {
  const { error, orgId, role } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "customer_stock");
  if (modErr) return modErr;
  if (!isAdminRole(role)) return bad("Setting up is done by an admin.", 403);
  return ok(await setupFacts(orgId!));
}
