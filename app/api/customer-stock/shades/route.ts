/**
 * GET  /api/customer-stock/shades?partyId=  → one exporter's shade records
 * POST /api/customer-stock/shades           → add one; a near spelling comes back as `similar` until confirmSimilar
 * Module gating is by the /api/customer-stock prefix.
 */

import { requireOrg, bad, canPostInventoryTxn } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { readJson, run } from "@/lib/formulas/route-helpers";
import { createShade, listShades } from "@/lib/dyeing/shades-server";

export const fetchCache = "force-no-store";
export const revalidate = 0;

export async function GET(req: Request) {
  const { error, orgId } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "customer_stock");
  if (modErr) return modErr;
  return run("shades", () => listShades(orgId!, new URL(req.url).searchParams.get("partyId") ?? ""));
}

export async function POST(req: Request) {
  const { error, orgId, role, session } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "customer_stock");
  if (modErr) return modErr;
  if (!canPostInventoryTxn(role)) return bad("You don't have permission to add a colour", 403);
  const body = await readJson(req);
  return run("shade", () => createShade(orgId!, body, (session?.user as any)?.id ?? null));
}
