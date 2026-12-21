/**
 * GET /api/production/load-reports?from=YYYY-MM-DD&to=YYYY-MM-DD
 *
 * Reports on machine loads that FINISHED in the period: by machine (quantity in and out, loss, load factor, run hours, throughput per hour,
 * downtime, re-runs), by formula, by customer, and re-runs by reason. Quantities only; read-only. Module `manufacturing` (machine loads
 * live there) is enforced here and by requireOrg(). Any signed-in user of the organisation may read it, like Machine loads.
 */

import { requireOrg } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { loadReports } from "@/lib/dyeing/reports-server";
import { run } from "@/lib/formulas/route-helpers";

export async function GET(req: Request) {
  const { error, orgId } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "manufacturing");
  if (modErr) return modErr;
  const q = new URL(req.url).searchParams;
  return run("batch reports", () => loadReports(orgId!, q.get("from"), q.get("to")));
}
