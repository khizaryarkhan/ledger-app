/** GET /api/customer-stock/my-work?today=YYYY-MM-DD&tz= → what is open in the dye house, for each job's work list. Read only, no money. */

import { requireOrg } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { myWorkFacts } from "@/lib/dyeing/my-work-server";
import { run } from "@/lib/formulas/route-helpers";

export const fetchCache = "force-no-store";
export const revalidate = 0;

export async function GET(req: Request) {
  const { error, orgId } = await requireOrg();
  if (error) return error;
  for (const key of ["customer_stock", "manufacturing"] as const) {
    const { error: modErr } = await requireModule(orgId!, key);
    if (modErr) return modErr;
  }
  const q = new URL(req.url).searchParams;
  return run("work list", () => myWorkFacts(orgId!, q.get("today"), q.get("tz")));
}
