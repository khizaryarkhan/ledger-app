/**
 * GET  /api/inventory/materials  → the drop-down lists for customer materials
 * POST /api/inventory/materials  { spec, aliases?, confirmSimilar? } → create one (anyone who receives goods)
 */
import { requireOrg, ok } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { createMaterial, listsFor } from "@/lib/dyeing/material-spec-server";
import { outcomeResponse } from "@/lib/dyeing/material-http";

export const fetchCache = "force-no-store";

export async function GET() {
  const { error, orgId } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "customer_stock");
  if (modErr) return modErr;
  return ok({ lists: await listsFor(orgId!) });
}

export async function POST(req: Request) {
  const { error, orgId } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "customer_stock");
  if (modErr) return modErr;
  return outcomeResponse(await createMaterial(orgId!, await req.json().catch(() => ({}))));
}
