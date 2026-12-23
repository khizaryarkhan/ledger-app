/**
 * GET  → the checks to show before starting a batch { blocks, warnings, cleanDown }
 * POST → record that the machine was cleaned down, and return the checks again
 */

import { requireOrg, bad, canWorkFloor } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { run } from "@/lib/formulas/route-helpers";
import { preflightFor, recordCleanDown } from "@/lib/dyeing/preflight-server";

export const fetchCache = "force-no-store";
export const revalidate = 0;

type Ctx = { params: { id: string } };

export async function GET(_req: Request, { params }: Ctx) {
  const { error, orgId, role } = await requireOrg({ allowFloor: true });
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "manufacturing");
  if (modErr) return modErr;
  if (!canWorkFloor(role)) return bad("You don't have permission to start batches", 403);
  return run("pre-flight", () => preflightFor(orgId!, params.id));
}

export async function POST(_req: Request, { params }: Ctx) {
  const { error, orgId, role } = await requireOrg({ allowFloor: true });
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "manufacturing");
  if (modErr) return modErr;
  if (!canWorkFloor(role)) return bad("You don't have permission to start batches", 403);
  return run("clean-down", () => recordCleanDown(orgId!, params.id));
}
