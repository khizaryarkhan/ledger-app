/** GET /api/customer-stock/jobs?closed=1 → { jobs, waiting, closed, shades } every dye lot with its stage and next step. Read only. */

import { db } from "@/db";
import { asc, eq } from "drizzle-orm";
import { shades } from "@/db/schema";
import { requireOrg } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { run } from "@/lib/formulas/route-helpers";
import { jobBoard } from "@/lib/dyeing/job-flow-server";

export const fetchCache = "force-no-store";
export const revalidate = 0;

export async function GET(req: Request) {
  const { error, orgId } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "customer_stock");
  if (modErr) return modErr;
  const withClosed = new URL(req.url).searchParams.get("closed") === "1";
  return run("job board", async () => {
    const [board, shadeList] = await Promise.all([
      jobBoard(orgId!, withClosed),
      db.select({ id: shades.id, partyId: shades.partyId, name: shades.name }).from(shades).where(eq(shades.orgId, orgId!)).orderBy(asc(shades.name)),
    ]);
    return { ...board, shades: shadeList };
  });
}
