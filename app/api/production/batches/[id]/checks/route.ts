/**
 * POST /api/production/batches/[id]/checks  { name, result: "Pass" | "Fail" | "Hold", value?, note? }
 * Record a check against a load. The load's quality status is derived from its checks (latest per name), so a failed check is
 * cleared by recording a new pass for it. Needs inventory permission.
 */

import { requireOrg, bad, canWorkFloor } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { addCheck } from "@/lib/dyeing/tracking-server";
import { readJson, run } from "@/lib/formulas/route-helpers";

export async function POST(req: Request, { params }: { params: { id: string } }) {
  const { error, orgId, role, session } = await requireOrg({ allowFloor: true });
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "manufacturing");
  if (modErr) return modErr;
  if (!canWorkFloor(role)) return bad("You don't have permission to record checks", 403);
  const body = await readJson(req);
  return run("add check", () => addCheck(orgId!, params.id, body, (session?.user as any)?.id ?? null));
}
