/**
 * GET /api/production/batches/loss?partyId=  → process loss per source lot over every finished load: loaded, lost, final,
 * loss %, the tolerance that applies and whether the loss is within it, abnormal, a gain, or report-only. Read-only.
 */

import { requireOrg } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { lossReport } from "@/lib/dyeing/tracking-server";
import { run } from "@/lib/formulas/route-helpers";

export const fetchCache = "force-no-store";
export const revalidate = 0;

export async function GET(req: Request) {
  const { error, orgId } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "manufacturing");
  if (modErr) return modErr;
  const partyId = new URL(req.url).searchParams.get("partyId");
  return run("loss report", () => lossReport(orgId!, { partyId }));
}
