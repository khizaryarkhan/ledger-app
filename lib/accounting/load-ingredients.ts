/**
 * Using up a finished load's dyes and chemicals (the ledger half; the rules are pure, in lib/dyeing/consumption.ts).
 *
 * The quantities frozen on the load by its formula are issued from OUR OWN stock at lot cost (customer-owned lots are never
 * offered: planIssue sees own stock only), and the cost is booked: Dr the item's cost account / Cr its stock account, one
 * entry per load (series Production, sourceType ProcessLoad). It lives here, not in lib/dyeing, because nothing there may
 * import the ledger.
 *
 * neon-http has no transactions, so: everything is PLANNED first (read-only; a shortfall is refused in words before anything
 * is claimed), the load is CLAIMED in one UPDATE so two clicks cannot use the stock twice, the entry is posted, the issues are
 * committed, and a failure after the entry is posted is compensated (stock put back, entry removed, claim released).
 */

import { db } from "@/db";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { apItems, journalEntries, processBatches } from "@/db/schema";
import { postJournalEntry, LedgerValidationError } from "@/lib/ledger";
import { commitIssue, loadItemCostInfo, planIssue, reverseInventoryByEntry } from "@/lib/inventory/valuation";
import { deleteEntry } from "@/lib/inventory/void";
import { consumeBlocker, ingredientEntryLines, usageFromSnapshot, type Usage } from "@/lib/dyeing/consumption";
import { round2, roundQty } from "@/lib/inventory/round";

const fail = (m: string): never => { throw new LedgerValidationError(m); };
const num = (v: unknown) => Number(v ?? 0);
const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function loadBatch(orgId: string, id: string) {
  if (!uuidRe.test(id)) fail("Load not found.");
  const [b] = await db.select({
    id: processBatches.id, batchNo: processBatches.batchNo, status: processBatches.status, endedAt: processBatches.endedAt,
    formulaId: processBatches.formulaId, snapshot: processBatches.formulaSnapshot, consumedAt: processBatches.consumedAt,
    cost: processBatches.ingredientCost, entryId: processBatches.consumptionEntryId,
  }).from(processBatches).where(and(eq(processBatches.id, id), eq(processBatches.orgId, orgId))).limit(1);
  if (!b) return fail("Load not found.");
  return b!;
}

/** What a load's ingredients are, whether they have been used up, and what stands in the way. For the load's screen. */
export async function ingredientsFor(orgId: string, batchId: string) {
  const b = await loadBatch(orgId, batchId);
  const snap = b.snapshot as { code?: string; version?: number; name?: string; lines?: any[] } | null;
  const usage = usageFromSnapshot(snap);
  const stock = usage.length ? await db.select({ id: apItems.id, onHand: apItems.onHandQty }).from(apItems).where(and(eq(apItems.orgId, orgId), inArray(apItems.id, usage.map(u => u.itemId)))) : [];
  const onHand = new Map(stock.map(s => [s.id, num(s.onHand)]));
  let docNumber: string | null = null;
  if (b.entryId) {
    const [e] = await db.select({ docNumber: journalEntries.docNumber }).from(journalEntries).where(and(eq(journalEntries.id, b.entryId), eq(journalEntries.orgId, orgId))).limit(1);
    docNumber = e?.docNumber ?? null;
  }
  const blocker = consumeBlocker({ status: b.status, consumedAt: b.consumedAt, formulaId: b.formulaId, usageCount: usage.length });
  return {
    hasFormula: !!b.formulaId, formula: snap ? { code: snap.code ?? "", version: snap.version ?? 1, name: snap.name ?? "" } : null,
    // Once used up there is nothing short: today's stock says nothing about a load that has already taken its share.
    lines: usage.map(u => ({ ...u, onHand: onHand.get(u.itemId) ?? 0, short: b.consumedAt ? 0 : Math.max(0, roundQty(u.qty - (onHand.get(u.itemId) ?? 0))) })),
    consumed: !!b.consumedAt, consumedAt: b.consumedAt, cost: b.cost == null ? null : num(b.cost), entryId: b.entryId, docNumber,
    canConsume: blocker == null, blocker: b.consumedAt ? null : blocker,
  };
}

/** Use up the load's ingredients now. Refused in words if the load is not finished, has no formula, was already done, or stock is short. */
export async function consumeLoadIngredients(orgId: string, batchId: string, actorId: string | null) {
  const b = await loadBatch(orgId, batchId);
  const usage: Usage[] = usageFromSnapshot(b.snapshot as any);
  const blocked = consumeBlocker({ status: b.status, consumedAt: b.consumedAt, formulaId: b.formulaId, usageCount: usage.length });
  if (blocked) fail(blocked);

  // PLAN: read-only. A shortfall is refused by name here, before anything is claimed or written.
  const items = await loadItemCostInfo(orgId, usage.map(u => u.itemId));
  const plans: { usage: Usage; plan: Awaited<ReturnType<typeof planIssue>> }[] = [];
  for (const u of usage) {
    const item = items.get(u.itemId);
    if (!item) fail(`${u.itemName} no longer exists, so it cannot be used up.`);
    if (!item!.tracked) fail(`${item!.name} is not a stocked item, so there is no stock to use up. Take it off the formula or make it a stocked item.`);
    plans.push({ usage: u, plan: await planIssue(orgId, item!, u.qty) });
  }
  const costs = plans.map(p => ({ itemName: p.usage.itemName, cost: p.plan.totalCost, costAccountId: items.get(p.usage.itemId)!.cogsAccountId!, stockAccountId: items.get(p.usage.itemId)!.assetAccountId! }));
  const total = round2(costs.reduce((s, c) => s + c.cost, 0));
  const lines = ingredientEntryLines(costs, b.batchNo);

  // CLAIM: one statement, so two clicks (or a finish and a retry) cannot both use the stock.
  const claimed = await db.update(processBatches).set({ consumedAt: new Date(), updatedAt: new Date() })
    .where(and(eq(processBatches.id, batchId), eq(processBatches.orgId, orgId), eq(processBatches.status, "Done"), isNull(processBatches.consumedAt)))
    .returning({ id: processBatches.id });
  if (!claimed.length) fail("This load's ingredients were just used up by someone else.");
  const release = () => db.update(processBatches).set({ consumedAt: null, updatedAt: new Date() }).where(and(eq(processBatches.id, batchId), eq(processBatches.orgId, orgId)));

  const date = (b.endedAt ? new Date(b.endedAt) : new Date()).toISOString().slice(0, 10);
  let entryId: string | null = null;
  try {
    if (lines.length) {
      const entry = await postJournalEntry({
        orgId, entryDate: date, memo: `${b.batchNo ?? "Load"} dyes and chemicals used`, series: "Production", sourceType: "ProcessLoad", createdBy: actorId, lines: lines as any,
      });
      entryId = entry.id;
    }
  } catch (e) { await release(); throw e; }

  try {
    for (const p of plans) {
      await commitIssue(orgId, { itemId: p.usage.itemId, plan: p.plan, movementType: "issue_production", refType: "ProcessLoad", refId: batchId, entryId, date, createdBy: actorId, note: `${b.batchNo ?? "Load"} ingredients` });
    }
  } catch (e) {
    // Part of the stock may have left: put it back, take the entry away, and free the claim so it can be retried.
    console.error(`[load-ingredients] issue failed after posting for load ${batchId}; compensating`, e);
    try { await reverseInventoryByEntry(orgId, entryId ?? batchId); if (entryId) await deleteEntry(orgId, entryId); }
    catch (c) { console.error(`[load-ingredients] COMPENSATION FAILED for load ${batchId} (entry ${entryId}): check stock against the ledger`, c); }
    await release();
    fail("The dyes and chemicals could not be used up, and nothing was changed. Try again.");
  }

  await db.update(processBatches).set({ ingredientCost: total.toFixed(4), consumptionEntryId: entryId, updatedAt: new Date() }).where(and(eq(processBatches.id, batchId), eq(processBatches.orgId, orgId)));
  return { cost: total, entryId, items: plans.map(p => ({ itemName: p.usage.itemName, qty: p.usage.qty, cost: round2(p.plan.totalCost) })) };
}

/**
 * Called when a load is finished: use its ingredients up if it has a formula. It NEVER throws: finishing a load is a fact of the
 * floor and must stand even if the stock records are short; the reason comes back so the screen can say so and offer a retry.
 */
export async function consumeOnFinish(orgId: string, batchId: string, actorId: string | null): Promise<{ posted: true; cost: number } | { posted: false; reason: string } | null> {
  try {
    const b = await loadBatch(orgId, batchId);
    if (!b.formulaId) return null;
    const r = await consumeLoadIngredients(orgId, batchId, actorId);
    return { posted: true, cost: r.cost };
  } catch (e: any) {
    if (e instanceof LedgerValidationError) return { posted: false, reason: e.message };
    console.error(`[load-ingredients] consume on finish failed for load ${batchId}:`, e);
    return { posted: false, reason: "The dyes and chemicals could not be used up. Open the load to try again." };
  }
}
