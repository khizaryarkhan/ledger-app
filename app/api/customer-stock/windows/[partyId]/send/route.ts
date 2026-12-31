/** POST /api/customer-stock/windows/[partyId]/send { to, note? } → email the customer their window, from the organisation's own mailbox */

import { requireOrg, ok, bad, canPostInventoryTxn } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { LedgerValidationError } from "@/lib/ledger";
import { logEvent } from "@/lib/audit";
import { rateLimit } from "@/lib/rate-limit";
import { sendEmail } from "@/lib/mailer";
import { readJson } from "@/lib/formulas/route-helpers";
import { letterhead } from "@/lib/dyeing/letterhead";
import { openWindow } from "@/lib/dyeing/customer-window-server";

export const runtime = "nodejs";
export const maxDuration = 60;

const ADDRESS = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/, MAX_TO = 5;
const esc = (v: string) => v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export async function POST(req: Request, { params }: { params: { partyId: string } }) {
  const { error, orgId, role, session } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "customer_stock");
  if (modErr) return modErr;
  if (!canPostInventoryTxn(role)) return bad("You don't have permission to share a customer window", 403);
  const b = await readJson(req);
  const to = String(b.to ?? "").split(/[,;]/).map(x => x.trim()).filter(Boolean);
  if (!to.length || to.length > MAX_TO || to.some(x => !ADDRESS.test(x))) return bad(`Give up to ${MAX_TO} email addresses, with a comma between them.`);
  if (!(await rateLimit(`customer-window-send:${orgId}`, 30, 3600)).ok) return bad("Too many emails in one hour. Copy the link instead.", 429);
  const note = String(b.note ?? "").trim().slice(0, 1000), user = session?.user as { id?: string; name?: string | null } | undefined;
  try {
    const state = await openWindow(orgId!, params.partyId, false, user?.id ?? null), from = await letterhead(orgId!), url = state.window?.url;
    if (!url) return bad("The link could not be read. Make a new link first.");
    const sent = await sendEmail(orgId!, {
      to: to.join(", "), subject: `Follow your orders with ${from.name}`,
      body: `<div style="font-family:system-ui,-apple-system,'Segoe UI',sans-serif;font-size:14px;line-height:1.55;color:#1c1917">
        <p>Hello ${esc(state.partyName)},</p>${note ? `<p>${esc(note).replace(/\n/g, "<br>")}</p>` : ""}
        <p>You can see your orders, answer lab dips and get your test reports and delivery papers on your own page. No password is needed.</p>
        <p><a href="${esc(url)}" style="display:inline-block;background:#047857;color:#fff;text-decoration:none;font-weight:600;padding:10px 18px;border-radius:6px">Open your page</a></p>
        <p style="font-size:12px;color:#78716c">Anyone with this link can open the page, so please share it only with people who should see your orders.</p>
        <p>${esc(from.name)}</p></div>`,
    });
    logEvent({ orgId: orgId!, eventType: "customer_window_shared", customerId: params.partyId, actorId: user?.id ?? null, actorName: user?.name ?? null, meta: { to: to.join(", ") } }).catch(e => console.error("[audit] window sent:", e));
    return ok({ sent: true, from: sent.from, state });
  } catch (e: any) {
    if (e instanceof LedgerValidationError) return bad(e.message);
    console.error("[customer-window] send failed:", e);
    return bad(`The email was not sent: ${e?.message || "unknown reason"}. You can copy the link instead.`, 500);
  }
}
