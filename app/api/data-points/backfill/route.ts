import { requireOrg, ok, bad } from "@/lib/api";
import { inngest } from "@/lib/inngest";
import { getSettings, isBackfillRunning } from "@/lib/data-points/server";
import { markBackfillStarted, markBackfillFailed } from "@/lib/data-points/qbo";

export const fetchCache = "force-no-store";
export const revalidate = 0;

const ADMIN_ROLES = new Set(["company_admin", "super_admin"]);

/** Re-read open invoices from QuickBooks to refresh their Class / Location / custom-field values. */
export async function POST() {
  const { error, orgId, role } = await requireOrg();
  if (error) return error;
  if (!ADMIN_ROLES.has(role ?? "")) return bad("Only an administrator can change data points.", 403);

  const settings = await getSettings(orgId!);
  if (isBackfillRunning(settings)) return ok({ status: "running" });
  await markBackfillStarted(orgId!);
  try {
    await inngest.send({ name: "data-points/backfill", data: { orgId } });
  } catch (e: any) {
    await markBackfillFailed(orgId!, e?.message || "Could not start the background job");
    return bad("Could not start reading invoices from QuickBooks. Try again.", 502);
  }
  return ok({ status: "started" });
}
