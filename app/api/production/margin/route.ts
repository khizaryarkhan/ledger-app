/**
 * GET /api/production/margin?from=YYYY-MM-DD&to=YYYY-MM-DD
 *
 * Margin per customer on loads finished in the period: revenue invoiced on their deliveries, less credits for process loss, less the cost of
 * the work (ingredients and cost to run) that revenue paid for. Read-only. Admins only: it shows cost and margin.
 */

import { NextResponse } from "next/server";
import { requireOrg } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { marginReport } from "@/lib/dyeing/margin-server";
import { isAdminRole, run } from "@/lib/formulas/route-helpers";

export const fetchCache = "force-no-store";
export const revalidate = 0;

export async function GET(req: Request) {
  const { error, orgId, role } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "customer_stock");
  if (modErr) return modErr;
  if (!isAdminRole(role)) return NextResponse.json({ error: "Only an administrator can see margin." }, { status: 403 });
  const q = new URL(req.url).searchParams;
  return run("margin", () => marginReport(orgId!, q.get("from"), q.get("to")));
}
