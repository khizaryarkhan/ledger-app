/**
 * POST  /api/customer-stock/samples/[id]/dips { grams, ratio?, lines[], startId?, swatchPlace?, note?, sentDate?, newRound?, email? } → record a lab dip
 * PATCH /api/customer-stock/samples/[id]/dips { sentDate, email? } → everything dyed and not sent goes to the customer.
 * email: also write to this address that a lab dip waits for their approval, in the words of subject? and message?
 * again: true (PATCH): they already have it; only the email goes once more
 */

import { requireOrg, bad, canPostInventoryTxn } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { readJson, run } from "@/lib/formulas/route-helpers";
import { LedgerValidationError } from "@/lib/ledger";
import { addDip, needsAnswer, sampleNews, sendDips } from "@/lib/dyeing/lab-dips-server";
import { dipLetter, mailWindow, readTo, tellCustomer, type Sender } from "@/lib/dyeing/window-mail-server";

export const runtime = "nodejs";
export const maxDuration = 60;

type Ctx = { params: { id: string } };

/** Everyone in the organisation reads; who may receive goods may also record. */
async function gate(level: "read" | "write") {
  const { error, orgId, role, session } = await requireOrg();
  if (error) return { error, orgId: "", actor: null, name: null };
  const { error: modErr } = await requireModule(orgId!, "customer_stock");
  if (modErr) return { error: modErr, orgId: "", actor: null, name: null };
  if (level !== "read" && !canPostInventoryTxn(role)) return { error: bad("You don't have permission to work on samples", 403), orgId: "", actor: null, name: null };
  return { error: null, orgId: orgId!, actor: (session?.user as { id?: string } | undefined)?.id ?? null, name: session?.user?.name ?? null };
}

/** Once the dip is marked as sent, tell the customer. A mail that fails is reported; the dip stays sent. */
async function tell(orgId: string, sampleId: string, to: string[] | null, by: Sender, own?: { subject?: unknown; message?: unknown }) {
  if (!to) return {};
  const news = await sampleNews(orgId, sampleId), emailError = await tellCustomer(orgId, news.partyId, to, dipLetter(news.colour, news.ref, own), by);
  return { emailed: !emailError, emailError };
}

export async function POST(req: Request, { params }: Ctx) {
  const { error, orgId, actor, name } = await gate("write");
  if (error) return error;
  const body = await readJson(req);
  return run("lab dip", async () => {
    const to = body.email && body.sentDate ? readTo(body.email) : null, saved = await addDip(orgId, params.id, body, actor);
    return { ...saved, ...await tell(orgId, params.id, to, { id: actor, name }) };
  });
}

export async function PATCH(req: Request, { params }: Ctx) {
  const { error, orgId, actor, name } = await gate("write");
  if (error) return error;
  const body = await readJson(req);
  if (body.again === true) return run("email about lab dips", async () => {
    const to = readTo(body.email);
    await needsAnswer(orgId, params.id);
    const news = await sampleNews(orgId, params.id);
    // Nothing is saved here, so an email that fails is the whole answer.
    try { await mailWindow(orgId, news.partyId, to, dipLetter(news.colour, news.ref, body), { id: actor, name }); }
    catch (e: any) { if (e instanceof LedgerValidationError) throw e; console.error("[lab dips] email again failed:", e); throw new LedgerValidationError(`The email was not sent: ${e?.message || "unknown reason"}`); }
    return { emailed: true };
  });
  return run("send lab dips", async () => {
    const to = body.email ? readTo(body.email) : null, { sent } = await sendDips(orgId, params.id, body.sentDate);
    return { sent, ...await tell(orgId, params.id, to, { id: actor, name }, body) };
  });
}
