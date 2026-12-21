/**
 * Loss claims: the db half of lib/dyeing/claims.ts. Raising a claim for process loss above tolerance on a customer's lot, agreeing an
 * amount with the customer, waiving or withdrawing it. This module NEVER reads or posts to the ledger (a guard enforces that for
 * lib/dyeing): the credit note itself is issued in lib/accounting/loss-claim-credit.ts. "Credited" is derived from the link that
 * module writes. Every query is scoped to the organisation. neon-http has no transactions: each change is claimed in its own UPDATE.
 */

import { db } from "@/db";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { apItems, inventoryLots, lossClaims, parties, transactionLinks } from "@/db/schema";
import { LedgerValidationError } from "@/lib/ledger";
import { nextDocNumber } from "@/lib/accounting/numbering";
import { roundQty } from "@/lib/inventory/round";
import { lossRowsFor, lossReport } from "@/lib/dyeing/tracking-server";
import { amountError, amountOf, claimView, drift, raiseError, transitionError } from "@/lib/dyeing/claims";

const num = (v: unknown) => Number(v ?? 0);
const fail = (m: string): never => { throw new LedgerValidationError(m); };
const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuid = (v: unknown): v is string => typeof v === "string" && uuidRe.test(v);
const str = (v: unknown, n: number) => (v == null || String(v).trim() === "" ? null : String(v).trim().slice(0, n));
const isDup = (e: any) => String(e?.code ?? e?.cause?.code ?? "") === "23505" || /duplicate key/i.test(String(e?.message ?? ""));

export const LOSS_CLAIM_CREDIT_RELATION = "loss_claim_credit";

/** Claims that have a live credit note, by claim id → the credit note's entry id. Derived from links alone. */
export async function creditedClaims(orgId: string, claimIds: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!claimIds.length) return out;
  const rows = await db.select({ claimId: transactionLinks.fromId, entryId: transactionLinks.toId }).from(transactionLinks)
    .where(and(eq(transactionLinks.orgId, orgId), eq(transactionLinks.relation, LOSS_CLAIM_CREDIT_RELATION), eq(transactionLinks.fromType, "LossClaim"), inArray(transactionLinks.fromId, claimIds)));
  for (const r of rows) out.set(r.claimId, r.entryId);
  return out;
}

/** Lots whose loss is above tolerance and that have no live claim yet: what could be claimed now. */
export async function claimCandidates(orgId: string, partyId?: string | null) {
  const rows = (await lossReport(orgId, { partyId: partyId ?? null })).filter(r => r.ownerPartyId && r.verdict === "abnormal" && r.abnormalQty > 0);
  if (!rows.length) return [];
  const live = await db.select({ lotId: lossClaims.lotId }).from(lossClaims)
    .where(and(eq(lossClaims.orgId, orgId), inArray(lossClaims.lotId, rows.map(r => r.lotId)), sql`${lossClaims.status} <> 'Withdrawn'`));
  const taken = new Set(live.map(l => l.lotId));
  return rows.filter(r => !taken.has(r.lotId));
}

export async function raiseClaim(orgId: string, input: { lotId?: unknown; note?: unknown }, actorId: string | null) {
  if (!isUuid(input.lotId)) fail("Choose the lot to claim for.");
  const lotId = String(input.lotId);
  const [row] = await lossRowsFor(orgId, [lotId]);
  if (!row) return fail("That lot has no finished batches yet, so it has no loss to claim.");
  const why = raiseError({ ownerPartyId: row.ownerPartyId, verdict: row.verdict, abnormalQty: row.abnormalQty, tolerancePct: row.tolerancePct });
  if (why) fail(why);
  // Checked before a number is taken, so a refused duplicate does not leave a gap in the series. The unique index still guards a true race.
  const [live] = await db.select({ no: lossClaims.claimNo }).from(lossClaims)
    .where(and(eq(lossClaims.orgId, orgId), eq(lossClaims.lotId, lotId), sql`${lossClaims.status} <> 'Withdrawn'`)).limit(1);
  if (live) fail(`This lot already has a claim (${live.no ?? "an earlier one"}). Open it, or withdraw it first to raise a new one.`);
  const claimNo = await nextDocNumber(orgId, "LossClaim");
  try {
    const [made] = await db.insert(lossClaims).values({
      orgId, claimNo, partyId: row.ownerPartyId!, lotId, loadedQty: row.loadedQty.toFixed(6), lostQty: row.lossQty.toFixed(6),
      tolerancePct: String(row.tolerancePct), abnormalQty: row.abnormalQty.toFixed(6), note: str(input.note, 255), createdBy: actorId,
    } as any).returning({ id: lossClaims.id });
    return { id: made.id, claimNo, abnormalQty: row.abnormalQty };
  } catch (e) { if (isDup(e)) fail("This lot already has a claim. Open it, or withdraw it first to raise a new one."); throw e; }
}

export async function listClaims(orgId: string, f: { partyId?: string | null; status?: string | null } = {}) {
  const conds = [eq(lossClaims.orgId, orgId)];
  if (f.partyId) { if (!isUuid(f.partyId)) fail("That customer is not valid."); conds.push(eq(lossClaims.partyId, f.partyId)); }
  const rows = await db.select({
    c: lossClaims, partyName: parties.name, lotNo: inventoryLots.lotNo, sourceLotNo: inventoryLots.sourceLotNo, itemName: apItems.name, uom: apItems.baseUom,
  }).from(lossClaims).leftJoin(parties, eq(parties.id, lossClaims.partyId)).leftJoin(inventoryLots, eq(inventoryLots.id, lossClaims.lotId))
    .leftJoin(apItems, eq(apItems.id, inventoryLots.itemId)).where(and(...conds)).orderBy(desc(lossClaims.createdAt)).limit(1000);
  const credited = await creditedClaims(orgId, rows.map(r => r.c.id));
  const now = new Map((await lossRowsFor(orgId, [...new Set(rows.map(r => r.c.lotId))])).map(r => [r.lotId, r]));
  const out = rows.map(({ c, ...x }) => {
    const entryId = credited.get(c.id) ?? null;
    const cur = now.get(c.lotId);
    return {
      id: c.id, claimNo: c.claimNo, partyId: c.partyId, partyName: x.partyName, lotId: c.lotId, lotNo: x.lotNo, sourceLotNo: x.sourceLotNo, itemName: x.itemName, uom: x.uom,
      loadedQty: num(c.loadedQty), lostQty: num(c.lostQty), tolerancePct: num(c.tolerancePct), abnormalQty: num(c.abnormalQty),
      amount: c.amount == null ? null : num(c.amount), storedStatus: c.status, status: claimView(c.status, !!entryId), note: c.note, createdAt: c.createdAt,
      creditEntryId: entryId, nowAbnormalQty: cur ? cur.abnormalQty : null, drift: drift({ abnormalQty: num(c.abnormalQty) }, cur ? { abnormalQty: cur.abnormalQty } : null),
    };
  });
  return f.status ? out.filter(r => r.status === f.status) : out;
}

/** The facts the credit note needs about ONE claim. No ledger access. */
export async function claimForCredit(orgId: string, id: string) {
  if (!isUuid(id)) fail("Claim not found.");
  const [r] = await db.select({ c: lossClaims, partyName: parties.name, lotNo: inventoryLots.lotNo, sourceLotNo: inventoryLots.sourceLotNo, uom: apItems.baseUom })
    .from(lossClaims).leftJoin(parties, eq(parties.id, lossClaims.partyId)).leftJoin(inventoryLots, eq(inventoryLots.id, lossClaims.lotId)).leftJoin(apItems, eq(apItems.id, inventoryLots.itemId))
    .where(and(eq(lossClaims.id, id), eq(lossClaims.orgId, orgId))).limit(1);
  if (!r) return fail("Claim not found.");
  const credited = (await creditedClaims(orgId, [id])).get(id) ?? null;
  return {
    id: r.c.id, claimNo: r.c.claimNo, partyId: r.c.partyId, partyName: r.partyName ?? "", lotNo: r.lotNo, sourceLotNo: r.sourceLotNo, uom: r.uom,
    abnormalQty: num(r.c.abnormalQty), amount: r.c.amount == null ? null : num(r.c.amount), status: r.c.status, creditEntryId: credited,
  };
}

/** Change the agreed amount or note. Not once credited, and not on a withdrawn claim. */
export async function updateClaim(orgId: string, id: string, input: { amount?: unknown; note?: unknown }) {
  const c = await claimForCredit(orgId, id);
  if (c.creditEntryId) fail("A credit note has been issued for this claim. Delete it first to change the claim.");
  if (c.status === "Withdrawn") fail("A withdrawn claim is closed.");
  const set: Record<string, unknown> = { updatedAt: new Date() };
  if (input.amount !== undefined) {
    const a = amountOf(input.amount);
    if (a !== null) { const why = amountError(a); if (why) fail(why); }
    if (a === null && c.status === "Agreed") fail("An agreed claim needs an amount. Reopen it first to clear the amount.");
    set.amount = a === null ? null : a.toFixed(2);
  }
  if (input.note !== undefined) set.note = str(input.note, 255);
  await db.update(lossClaims).set(set as any).where(and(eq(lossClaims.id, id), eq(lossClaims.orgId, orgId), eq(lossClaims.status, c.status)));
  return { id };
}

export async function setClaimStatus(orgId: string, id: string, to: unknown, input: { amount?: unknown } = {}) {
  const c = await claimForCredit(orgId, id);
  const amount = input.amount !== undefined && input.amount !== "" ? amountOf(input.amount) : c.amount;
  const why = transitionError(c.status, String(to), !!c.creditEntryId, amount);
  if (why) fail(why);
  if (c.status === String(to) && input.amount === undefined) return { id, status: c.status };
  const set: Record<string, unknown> = { status: String(to), updatedAt: new Date(), decidedAt: String(to) === "Open" ? null : new Date() };
  if (amount !== null) set.amount = amount.toFixed(2);
  // Claimed in the statement itself: a second click, or a change made by someone else meanwhile, updates nothing.
  const done = await db.update(lossClaims).set(set as any).where(and(eq(lossClaims.id, id), eq(lossClaims.orgId, orgId), eq(lossClaims.status, c.status))).returning({ id: lossClaims.id });
  if (!done.length) fail("That claim was changed by someone else. Reload it.");
  return { id, status: String(to), qty: roundQty(c.abnormalQty) };
}
