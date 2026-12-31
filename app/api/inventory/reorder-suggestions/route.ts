/**
 * GET /api/inventory/reorder-suggestions
 *
 * Tracked, purchasable items whose available stock (on hand + expected -
 * committed) is below their minimum on-hand, grouped by preferred supplier.
 * Rules live in lib/inventory/reorder.ts, the gathering in reorder-server.ts.
 *
 * Expected  = open PO lines (not closed, PO not closed/rejected) + open MO output
 * Committed = open SO lines + lots allocated to manufacturing orders
 * (the same inputs Stock Status uses, minus closed PO lines, which are no
 * longer expected).
 */

import { requireReadScope, ok } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { reorderSuggestions } from "@/lib/inventory/reorder-server";

export async function GET() {
  const { error, orgId, orgIds } = await requireReadScope();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "manufacturing");
  if (modErr) return modErr;
  return ok(await reorderSuggestions(orgIds!));
}
