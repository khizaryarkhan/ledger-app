/**
 * The accounting side of loss claims: issuing the credit note for an AGREED claim. lib/dyeing never reads the ledger, so this lives here.
 *
 * The credit note goes through the ordinary CreditNote path (postDocument), with ONE service line for the agreed amount and no goods
 * returned, so it is a pure price credit: it moves no stock and debits the income account of the service item chosen. A claim can have
 * one live credit note (a unique index on the link), "credited" is derived from that link, and deleting the credit note with the ordinary
 * delete frees the claim again. deleteDocument is untouched.
 */

import { db } from "@/db";
import { and, eq } from "drizzle-orm";
import { apItems, customers as customersTable } from "@/db/schema";
import { LedgerValidationError } from "@/lib/ledger";
import { postDocument, deleteDocument } from "@/lib/accounting/documents";
import { createLink } from "@/lib/accounting/links";
import { foreignCurrencyProblem } from "@/lib/accounting/delivery-invoice";
import { itemCanBeSold, kindOf } from "@/lib/inventory/item-kinds";
import { LOSS_CLAIM_CREDIT_RELATION, claimForCredit } from "@/lib/dyeing/claims-server";
import { amountError, creditLine } from "@/lib/dyeing/claims";

const fail = (m: string): never => { throw new LedgerValidationError(m); };
const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuid = (v: unknown): v is string => typeof v === "string" && uuidRe.test(v);
const isDup = (e: any) => String(e?.code ?? e?.cause?.code ?? "") === "23505" || /duplicate key/i.test(String(e?.message ?? ""));
const isDay = (v: unknown): v is string => {
  const m = typeof v === "string" ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(v) : null;
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dim = [31, y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][mo - 1];
  return mo >= 1 && mo <= 12 && d >= 1 && d <= dim;
};

export type CreditPlan = {
  claim: { id: string; claimNo: string | null; partyName: string; partyId: string };
  service: { id: string; name: string } | null;
  line: { description: string; amount: number } | null;
  total: number; problems: string[]; terms: { termsDays: number | null };
};

/** What issuing the credit would post. Read-only: the same plan is used to preview and to post. */
export async function planClaimCredit(orgId: string, claimId: string, serviceItemId: unknown): Promise<CreditPlan> {
  const c = await claimForCredit(orgId, claimId);
  const problems: string[] = [];
  if (c.creditEntryId) problems.push("A credit note has already been issued for this claim.");
  else if (c.status !== "Agreed") problems.push(c.status === "Open" ? "Agree an amount with the customer first (mark the claim Agreed)." : `A ${c.status.toLowerCase()} claim cannot be credited.`);
  const amountProblem = amountError(c.amount);
  if (amountProblem && c.status === "Agreed") problems.push(amountProblem);

  let service: CreditPlan["service"] = null;
  if (!isUuid(serviceItemId)) problems.push("Choose the service item the credit is booked against.");
  else {
    const [s] = await db.select().from(apItems).where(and(eq(apItems.id, String(serviceItemId)), eq(apItems.orgId, orgId))).limit(1);
    if (!s) problems.push("That service item was not found.");
    else if (kindOf(s.productType).tracked) problems.push(`${s.name} is a stocked item. Choose a service or other non-stock item, so the credit never moves stock.`);
    else if (!itemCanBeSold(s)) problems.push(`${s.name} cannot be sold.`);
    else if (!s.incomeAccountId) problems.push(`${s.name} has no income account. Set one on the item first.`);
    else service = { id: s.id, name: s.name };
  }
  const ccy = await foreignCurrencyProblem(orgId, c.partyId, c.partyName);
  if (ccy) problems.push(ccy);
  const [cust] = await db.select({ terms: customersTable.paymentTerms }).from(customersTable).where(and(eq(customersTable.id, c.partyId), eq(customersTable.orgId, orgId))).limit(1);

  const line = c.amount && c.amount > 0 ? creditLine({ claimNo: c.claimNo, lotNo: c.lotNo, sourceLotNo: c.sourceLotNo, abnormalQty: c.abnormalQty, uom: c.uom, amount: c.amount }) : null;
  return { claim: { id: c.id, claimNo: c.claimNo, partyName: c.partyName, partyId: c.partyId }, service, line, total: line?.amount ?? 0, problems, terms: { termsDays: cust?.terms ?? null } };
}

export type CreditInput = { claimId?: unknown; serviceItemId?: unknown; creditDate?: unknown; reference?: unknown; memo?: unknown };

/** Issue the credit note for an agreed claim. Refuses, naming why, anything the plan reports; ties the claim to it or undoes itself. */
export async function creditLossClaim(orgId: string, input: CreditInput, actorId: string | null) {
  if (!isUuid(input.claimId)) fail("Claim not found.");
  if (!isDay(input.creditDate)) fail("Give the credit note date as a real day (YYYY-MM-DD).");
  const plan = await planClaimCredit(orgId, String(input.claimId), input.serviceItemId);
  if (plan.problems.length) fail(plan.problems[0]);
  const [s] = await db.select().from(apItems).where(and(eq(apItems.id, plan.service!.id), eq(apItems.orgId, orgId))).limit(1);

  const entry = await postDocument(orgId, {
    type: "CreditNote", date: input.creditDate as string,
    memo: input.memo ? String(input.memo).trim().slice(0, 500) : `Process loss claim ${plan.claim.claimNo ?? ""}`.trim(),
    partyType: "Customer", partyId: plan.claim.partyId, partyLabel: plan.claim.partyName,
    reasonCode: "other", reference: input.reference ? String(input.reference).trim().slice(0, 64) : plan.claim.claimNo,
    goodsReturned: false,
    lines: [{ accountId: s!.incomeAccountId!, itemId: s!.id, description: plan.line!.description, qty: 1, rate: plan.line!.amount, amount: plan.line!.amount, taxRateId: s!.taxRateId ?? null }],
  } as any, actorId);

  // Tie the claim to this credit note. If that cannot be completed the credit note is removed again: a credit the claim does not know
  // about would let the same claim be credited twice.
  try {
    await createLink(orgId, { fromType: "LossClaim", fromId: plan.claim.id, toType: "CreditNote", toId: entry.id, relation: LOSS_CLAIM_CREDIT_RELATION, amount: plan.line!.amount, contextEntryId: entry.id }, actorId);
  } catch (e) {
    console.error(`[loss-claim] could not tie ${entry.docNumber} to claim ${plan.claim.claimNo}; removing the credit note`, e);
    try { await deleteDocument(orgId, entry.id, actorId); }
    catch (undo) {
      console.error("[loss-claim] COULD NOT remove the credit note after a failed link; delete it by hand:", entry.id, undo);
      fail(`Credit note ${entry.docNumber ?? ""} was created but could not be tied to the claim, and could not be removed automatically. Delete it before crediting again.`);
    }
    if (isDup(e)) fail("This claim was just credited by someone else. Nothing further was posted; reload and check.");
    throw e;
  }
  return { id: entry.id, docNumber: entry.docNumber, txnNo: entry.txnNo, total: plan.total, claimNo: plan.claim.claimNo };
}
