/**
 * POST /api/production/formulas/[id]/status  { status: "Draft" | "Trial" | "Approved" | "Retired" }
 * Approving needs the latest trial approved when there are trials. An approved formula can only be retired. Admin only.
 */

import { requireOrg, bad } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { setFormulaStatus } from "@/lib/formulas/formula-server";
import { isAdminRole, readJson, run } from "@/lib/formulas/route-helpers";

export async function POST(req: Request, { params }: { params: { id: string } }) {
  const { error, orgId, role, session, job } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "manufacturing");
  if (modErr) return modErr;
  if (!isAdminRole(role) && !job?.includes("lab")) return bad("Formulas are managed by the lab and admins.", 403);
  const body = await readJson(req);
  return run("status", () => setFormulaStatus(orgId!, params.id, String(body?.status ?? ""), (session?.user as any)?.id ?? null));
}
