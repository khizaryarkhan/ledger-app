/** POST /api/inventory/shipping/invoice → create an Invoice from shipments (revenue only). */

import { adminOr } from "@/lib/dyeing/job-duties";
import { requireOrg, ok, bad } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { invoiceFromShipments, type InvoiceFromShipmentsInput } from "@/lib/inventory/shipping";
import { LedgerValidationError } from "@/lib/ledger";

export async function POST(req: Request) {
  const { error, orgId, role, session, job } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "manufacturing");
  if (modErr) return modErr;
  if (!adminOr(role, job, "bill")) return bad("Admins only", 403);
  const body = (await req.json().catch(() => ({}))) as InvoiceFromShipmentsInput;
  try {
    const res = await invoiceFromShipments(orgId!, body, (session?.user as any)?.id ?? null);
    return ok(res);
  } catch (e: any) {
    if (e instanceof LedgerValidationError) return bad(e.message);
    console.error("[shipping] invoice failed:", e);
    return bad("Failed to create invoice", 500);
  }
}
