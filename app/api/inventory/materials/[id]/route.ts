/** PATCH /api/inventory/materials/[id]  { spec?, aliases?, status?, confirmSimilar? } or { mergeInto } (admins). */
import { requireOrg, bad } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { retireInto, updateMaterial } from "@/lib/dyeing/material-spec-server";
import { outcomeResponse } from "@/lib/dyeing/material-http";

export async function PATCH(req: Request, { params }: { params: { id: string } }) {
  const { error, orgId, role } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "customer_stock");
  if (modErr) return modErr;
  if (!["company_admin", "super_admin"].includes(role!)) return bad("Admins only", 403);
  const b = await req.json().catch(() => ({}));
  return outcomeResponse(b?.mergeInto ? await retireInto(orgId!, params.id, String(b.mergeInto)) : await updateMaterial(orgId!, params.id, b));
}
