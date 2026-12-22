/** POST /api/inventory/materials/lists  { list, value } → add a drop-down value (admins). */
import { requireOrg, ok, bad } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { addListValue } from "@/lib/dyeing/material-spec-server";

export async function POST(req: Request) {
  const { error, orgId, role } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "customer_stock");
  if (modErr) return modErr;
  if (!["company_admin", "super_admin"].includes(role!)) return bad("Admins only", 403);
  const b = await req.json().catch(() => ({}));
  const r = await addListValue(orgId!, b?.list, b?.value);
  return "error" in r ? bad(r.error) : ok(r);
}
