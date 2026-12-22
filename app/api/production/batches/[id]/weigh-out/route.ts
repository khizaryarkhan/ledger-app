/**
 * GET /api/production/batches/[id]/weigh-out → the load's dispensing list: the frozen ingredient quantities, what own stock
 * can cover and the lots to take first (earliest expiry). Read-only: nothing is reserved or consumed here.
 */

import { requireOrg } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { weighOutSheet } from "@/lib/formulas/formula-server";
import { run } from "@/lib/formulas/route-helpers";

export const fetchCache = "force-no-store";
export const revalidate = 0;

export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const { error, orgId } = await requireOrg({ allowFloor: true });
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "manufacturing");
  if (modErr) return modErr;
  return run("weigh-out", () => weighOutSheet(orgId!, params.id));
}
