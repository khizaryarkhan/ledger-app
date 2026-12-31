/**
 * GET  /api/production/formulas?status=&partyId=&q=  → formulas (every version) with trial and load counts
 * POST /api/production/formulas                       → create version 1 { code?, name, partyId?, itemId?, baseMaterial?, reference?, mediumRatio?, processNotes?, lines[] }
 *
 * A formula is the ingredient list for treating one load (a % of its weight or an amount per litre of medium). Master data,
 * so writes are admin-only, like items and BOMs.
 */

import { requireOrg, bad } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { createFormula, listFormulas } from "@/lib/formulas/formula-server";
import { isAdminRole, readJson, run } from "@/lib/formulas/route-helpers";

export async function GET(req: Request) {
  const { error, orgId } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "manufacturing");
  if (modErr) return modErr;
  const sp = new URL(req.url).searchParams;
  return run("list", () => listFormulas(orgId!, { status: sp.get("status"), partyId: sp.get("partyId"), q: sp.get("q") }));
}

export async function POST(req: Request) {
  const { error, orgId, role, session, job } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "manufacturing");
  if (modErr) return modErr;
  if (!isAdminRole(role) && !job?.includes("lab")) return bad("Formulas are managed by the lab and admins.", 403);
  const body = await readJson(req);
  return run("create", () => createFormula(orgId!, body, (session?.user as any)?.id ?? null));
}
