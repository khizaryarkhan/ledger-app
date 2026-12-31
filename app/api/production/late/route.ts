/**
 * GET   /api/production/late?today=YYYY-MM-DD&tz= → every open job with a date: when it will really be ready, why, and what would save it. Writes nothing
 * POST  /api/production/late { key, moves, today, tz } → make one suggested change, after working it out again
 * PATCH /api/production/late { daysAfterDyeing }  → days needed after dyeing; empty = measured from past batches
 */

import { requireOrg, bad, canPostInventoryTxn } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { readJson, run } from "@/lib/formulas/route-helpers";
import { adminOr } from "@/lib/dyeing/job-duties";
import { memberRole } from "@/lib/roles-server";
import { applyFix, lateForecast, mayChange, myMessage, saveDaysAfter } from "@/lib/dyeing/late-server";

export const fetchCache = "force-no-store";
export const revalidate = 0;
export const maxDuration = 60;

async function gate() {
  const got = await requireOrg();
  if (got.error) return got;
  for (const key of ["manufacturing", "customer_stock"] as const) { const { error } = await requireModule(got.orgId!, key); if (error) return { ...got, error }; }
  return got;
}

export async function GET(req: Request) {
  const { error, orgId, role, job, session } = await gate();
  if (error) return error;
  if (role === "rep") return bad("This screen is not part of your work.", 403);
  const q = new URL(req.url).searchParams, user = session?.user as { id?: string; impersonatedBy?: unknown } | undefined, userId = user?.id;
  return run("dates at risk", async () => {
    const [forecast, message, custom] = await Promise.all([lateForecast(orgId!, q.get("today"), q.get("tz")), userId ? myMessage(orgId!, userId) : null, userId && role !== "super_admin" ? memberRole(orgId!, userId) : null]);
    // What this person can really do: a view-only role, or somebody signed in as another, is not shown buttons that would be refused.
    const canAct = !user?.impersonatedBy && canPostInventoryTxn(role) && mayChange(custom);
    return { ...forecast, message, canAct, canSet: canAct && adminOr(role, job ?? null, "plan") };
  });
}

export async function POST(req: Request) {
  const { error, orgId, role } = await gate();
  if (error) return error;
  if (!canPostInventoryTxn(role)) return bad("You don't have permission to plan batches", 403);
  const body = await readJson(req);
  return run("make a suggested change", () => applyFix(orgId!, body));
}

export async function PATCH(req: Request) {
  const { error, orgId, role, job } = await gate();
  if (error) return error;
  if (!adminOr(role, job ?? null, "plan")) return bad("Only an admin or the planner can change this.", 403);
  const body = await readJson(req);
  return run("days after dyeing", () => saveDaysAfter(orgId!, body?.daysAfterDyeing));
}
