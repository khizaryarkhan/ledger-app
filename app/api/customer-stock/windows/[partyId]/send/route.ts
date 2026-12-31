/** POST /api/customer-stock/windows/[partyId]/send { to, note? } → email the customer their window, from the organisation's own mailbox */

import { requireOrg, ok, bad, canPostInventoryTxn } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { LedgerValidationError } from "@/lib/ledger";
import { readJson } from "@/lib/formulas/route-helpers";
import { mailWindow, readTo } from "@/lib/dyeing/window-mail-server";

export const runtime = "nodejs";
export const maxDuration = 60;

export async function POST(req: Request, { params }: { params: { partyId: string } }) {
  const { error, orgId, role, session } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "customer_stock");
  if (modErr) return modErr;
  if (!canPostInventoryTxn(role)) return bad("You don't have permission to share a customer window", 403);
  const b = await readJson(req), user = session?.user as { id?: string; name?: string | null } | undefined;
  try {
    const sent = await mailWindow(orgId!, params.partyId, readTo(b.to), {
      subject: from => `Follow your orders with ${from}`, button: "Open your page",
      lines: [String(b.note ?? "").trim().slice(0, 1000), "You can see your orders, approve lab dips, write to us and get your test reports and delivery papers on your own page. No password is needed."],
    }, { id: user?.id ?? null, name: user?.name ?? null });
    return ok({ sent: true, ...sent });
  } catch (e: any) {
    if (e instanceof LedgerValidationError) return bad(e.message);
    console.error("[customer-window] send failed:", e);
    return bad(`The email was not sent: ${e?.message || "unknown reason"}. You can copy the link instead.`, 500);
  }
}
