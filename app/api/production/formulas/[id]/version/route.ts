/**
 * POST /api/production/formulas/[id]/version → a copy of this version as a new Draft with the next version number. Admin only.
 */

import { requireOrg, bad } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { newVersion } from "@/lib/formulas/formula-server";
import { isAdminRole, run } from "@/lib/formulas/route-helpers";

export async function POST(_req: Request, { params }: { params: { id: string } }) {
  const { error, orgId, role, session, job } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "manufacturing");
  if (modErr) return modErr;
  if (!isAdminRole(role) && !job?.includes("lab")) return bad("Formulas are managed by the lab and admins.", 403);
  return run("version", () => newVersion(orgId!, params.id, (session?.user as any)?.id ?? null));
}
