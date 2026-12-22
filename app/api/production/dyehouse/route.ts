/** GET /api/production/dyehouse?today=YYYY-MM-DD&tz= → everything that needs attention in the dyehouse. Read-only, no money. */

import { requireOrg } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { dyehouseDashboard } from "@/lib/dyeing/dyehouse-server";
import { run } from "@/lib/formulas/route-helpers";

export const fetchCache = "force-no-store";
export const revalidate = 0;

export async function GET(req: Request) {
  const { error, orgId } = await requireOrg();
  if (error) return error;
  for (const key of ["manufacturing", "customer_stock"] as const) {
    const { error: modErr } = await requireModule(orgId!, key);
    if (modErr) return modErr;
  }
  const q = new URL(req.url).searchParams;
  return run("dyehouse dashboard", () => dyehouseDashboard(orgId!, q.get("today"), q.get("tz")));
}
