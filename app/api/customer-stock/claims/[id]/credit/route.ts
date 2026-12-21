/**
 * POST /api/customer-stock/claims/[id]/credit  { serviceItemId, creditDate?, reference?, memo?, preview? }
 *
 * Issue the credit note for an AGREED claim through the ordinary Credit Note engine: one service line for the agreed amount, no goods
 * returned, so it moves no stock. With `preview: true` it returns what would be posted and anything that blocks it, and writes nothing.
 * Admin only. Module `customer_stock` is enforced by requireOrg().
 */

import { requireOrg, bad } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { creditLossClaim, planClaimCredit } from "@/lib/accounting/loss-claim-credit";
import { isAdminRole, readJson, run } from "@/lib/formulas/route-helpers";

export async function POST(req: Request, { params }: { params: { id: string } }) {
  const { error, orgId, role, session } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "customer_stock");
  if (modErr) return modErr;
  if (!isAdminRole(role)) return bad("Credit notes are issued by admins.", 403);
  const body = await readJson(req);
  if (body?.preview) return run("preview claim credit", () => planClaimCredit(orgId!, params.id, body.serviceItemId));
  return run("credit claim", () => creditLossClaim(orgId!, { ...body, claimId: params.id }, (session?.user as any)?.id ?? null));
}
