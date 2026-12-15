import { requireOrg, ok, bad } from "@/lib/api";
import { discoverQbo } from "@/lib/data-points/qbo";

export const fetchCache = "force-no-store";
export const revalidate = 0;
export const maxDuration = 60;

const ADMIN_ROLES = new Set(["company_admin", "super_admin"]);

/** Read the company's recent QuickBooks invoices and report which fields carry which values. Changes nothing. */
export async function POST() {
  const { error, orgId, role } = await requireOrg();
  if (error) return error;
  if (!ADMIN_ROLES.has(role ?? "")) return bad("Only an administrator can change data points.", 403);
  try {
    return ok(await discoverQbo(orgId!));
  } catch (e: any) {
    console.error("data points discover failed:", e);
    return bad(e?.message?.startsWith("QuickBooks is not connected") ? e.message : "Could not read invoices from QuickBooks. Try again in a moment.", 502);
  }
}
