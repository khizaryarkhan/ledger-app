/**
 * GET  /api/customer-stock/windows/[partyId]/messages → everything written with this customer, by order
 * POST /api/customer-stock/windows/[partyId]/messages { orderId?, body, upTo?, email? } → answer on their page. upTo: the last message on the
 *      screen; what came in later still waits. email: also write to this address
 * POST … { orderId?, upTo, done: true } → read, no answer needed
 */

import { requireOrg, bad, canPostInventoryTxn } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { logEvent } from "@/lib/audit";
import { readJson, run } from "@/lib/formulas/route-helpers";
import { conversation, noReplyNeeded, replyToCustomer } from "@/lib/dyeing/customer-messages-server";
import { readTo, tellCustomer } from "@/lib/dyeing/window-mail-server";

export const runtime = "nodejs";
export const maxDuration = 60;
export const fetchCache = "force-no-store";
export const revalidate = 0;

type Ctx = { params: { partyId: string } };

async function gate() {
  const { error, orgId, role, session } = await requireOrg();
  if (error) return { error, orgId: "", by: { id: null, name: null } };
  const { error: modErr } = await requireModule(orgId!, "customer_stock");
  if (modErr) return { error: modErr, orgId: "", by: { id: null, name: null } };
  if (!canPostInventoryTxn(role)) return { error: bad("You don't have permission to write to customers", 403), orgId: "", by: { id: null, name: null } };
  return { error: null, orgId: orgId!, by: { id: (session?.user as { id?: string } | undefined)?.id ?? null, name: session?.user?.name ?? null } };
}

export async function GET(_req: Request, { params }: Ctx) {
  const { error, orgId } = await gate();
  if (error) return error;
  return run("customer messages", () => conversation(orgId, params.partyId));
}

export async function POST(req: Request, { params }: Ctx) {
  const { error, orgId, by } = await gate();
  if (error) return error;
  const body = await readJson(req);
  if (body.done === true) return run("customer message read", () => noReplyNeeded(orgId, params.partyId, body, by.id));
  return run("answer customer", async () => {
    const to = body.email ? readTo(body.email) : null, said = await replyToCustomer(orgId, params.partyId, body, by);
    logEvent({ orgId, eventType: "customer_window_reply", customerId: said.partyId, actorId: by.id, actorName: by.name, meta: { orderId: said.orderId } }).catch(e => console.error("[audit] customer reply:", e));
    if (!to) return { sent: true };
    const emailError = await tellCustomer(orgId, said.partyId, to, { subject: from => `A message from ${from}`, lines: [said.body], button: "Read and answer" }, by);
    return { sent: true, emailed: !emailError, emailError };
  });
}
