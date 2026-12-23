/**
 * GET /api/customer-stock/on-time?today=YYYY-MM-DD&from=&to=
 *
 * On-time delivery per dye lot and per customer. Read-only. `today` is the viewer's own day; from/to filter on the
 * Expected Completion Date. Module `customer_stock`.
 */

import { requireOrg } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { onTimeReport } from "@/lib/dyeing/on-time-server";
import { isCalendarDay } from "@/lib/dyeing/job-card";
import { run } from "@/lib/formulas/route-helpers";

export const fetchCache = "force-no-store";

export async function GET(req: Request) {
  const { error, orgId } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "customer_stock");
  if (modErr) return modErr;
  const q = new URL(req.url).searchParams;
  const day = (k: string) => (isCalendarDay(q.get(k)) ? q.get(k) : null);
  return run("on-time delivery", () => onTimeReport(orgId!, day("today") ?? new Date().toISOString().slice(0, 10), day("from"), day("to")));
}
