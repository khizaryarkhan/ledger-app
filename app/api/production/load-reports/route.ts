/**
 * GET /api/production/load-reports?from=YYYY-MM-DD&to=YYYY-MM-DD
 *
 * Reports on machine loads that FINISHED in the period: by machine (quantity in and out, loss, load factor, run hours, throughput per hour,
 * downtime, re-runs), by formula, by customer, and re-runs by reason. Quantities only; read-only. Module `manufacturing` (machine loads
 * live there) is enforced here and by requireOrg(). Any signed-in user of the organisation may read it, like Machine loads; someone held to a job that
 * does not bill gets it without costs.
 */

import { requireOrg } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { loadReports } from "@/lib/dyeing/reports-server";
import { holds } from "@/lib/dyeing/job-duties";
import { withoutCosts } from "@/lib/dyeing/reports";
import { run } from "@/lib/formulas/route-helpers";

export async function GET(req: Request) {
  const { error, orgId, job } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "manufacturing");
  if (modErr) return modErr;
  const q = new URL(req.url).searchParams;
  return run("batch reports", async () => {
    const report = await loadReports(orgId!, q.get("from"), q.get("to"));
    return holds(job, "bill") ? report : withoutCosts(report);
  });
}
