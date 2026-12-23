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
import { and, eq, inArray, isNotNull, isNull, or } from "drizzle-orm";
import { apItems, inventoryLots, journalEntries, processBatches } from "@/db/schema";
import { postJournalEntry, LedgerValidationError } from "@/lib/ledger";
import { allocatedByLot, commitIssue, loadItemCostInfo, planIssue, reverseInventoryByEntry } from "@/lib/inventory/valuation";
import { deleteEntry } from "@/lib/inventory/void";
import { cleanWeighing, consumeBlocker, ingredientEntryLines, quantityToUse, usageFromSnapshot, varianceOf, withAdditions, type Usage, type Weighing } from "@/lib/dyeing/consumption";
import { round2, roundQty } from "@/lib/inventory/round";

const fail = (m: string): never => { throw new LedgerValidationError(m); };
const num = (v: unknown) => Number(v ?? 0);
const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function loadBatch(orgId: string, id: string) {
  if (!uuidRe.test(id)) fail("Batch not found.");
  const [b] = await db.select({
    id: processBatches.id, batchNo: processBatches.batchNo, status: processBatches.status, endedAt: processBatches.endedAt,
    formulaId: processBatches.formulaId, snapshot: processBatches.formulaSnapshot, consumedAt: processBatches.consumedAt,
    cost: processBatches.ingredientCost, entryId: processBatches.consumptionEntryId, actuals: processBatches.ingredientActuals,
    drainedAt: processBatches.drainedAt, additions: processBatches.additions,
  }).from(processBatches).where(and(eq(processBatches.id, id), eq(processBatches.orgId, orgId))).limit(1);
  if (!b) return fail("Batch not found.");
  return b!;
}

/** What was recorded as weighed for this load, read back through the same cleaning as when it was saved. Nothing recorded = the plan. */
function weighingsOf(b: { actuals: unknown }): Map<string, Weighing> {
  const c = cleanWeighing(b.actuals ?? []);
  return new Map("lines" in c ? c.lines.map(w => [w.itemId, w] as [string, Weighing]) : []);
}

/** Our own open lots of these items with what each can still give (its balance less what manufacturing orders have allocated). */
async function ownLotOffers(orgId: string, itemIds: string[]) {
  if (!itemIds.length) return [];
  const lots = await db.select().from(inventoryLots)
    .where(and(eq(inventoryLots.orgId, orgId), inArray(inventoryLots.itemId, itemIds), eq(inventoryLots.status, "Open"), isNull(inventoryLots.ownerPartyId)));
  const reserved = await allocatedByLot(orgId, lots.map(l => l.id), null);
  return lots.map(l => ({
    itemId: l.itemId, lotId: l.id, lotNo: l.lotNo, expiryDate: l.expiryDate ?? null, receivedDate: l.receivedDate ?? null, supplierBatchNo: l.supplierBatchNo ?? null,
    available: Math.max(0, roundQty(num(l.remainingQty) - (reserved.get(l.id) ?? 0))),
  })).filter(l => l.available > 0);
}

/** The weighed picks with `extra` more, drawn from the oldest free lots; null when there is not enough. */
async function addOldestFirst(orgId: string, itemId: string, picks: { lotId: string; qty: number }[], extra: number) {
  const out = new Map(picks.map(p => [p.lotId, p.qty]));
  const offers = (await ownLotOffers(orgId, [itemId])).sort((a, b) => (a.receivedDate ?? "").localeCompare(b.receivedDate ?? "") || a.lotId.localeCompare(b.lotId));
  let left = extra;
  for (const o of offers) {
    const take = roundQty(Math.min(left, o.available - (out.get(o.lotId) ?? 0)));
    if (take > 0) { out.set(o.lotId, roundQty((out.get(o.lotId) ?? 0) + take)); left = roundQty(left - take); }
  }
  return left > 1e-6 ? null : [...out].map(([lotId, qty]) => ({ lotId, qty }));
}

/** What a load's ingredients are, whether they have been used up, and what stands in the way. For the load's screen. */
export async function ingredientsFor(orgId: string, batchId: string) {
  const b = await loadBatch(orgId, batchId);
  const snap = b.snapshot as { code?: string; version?: number; name?: string; lines?: any[] } | null;
  const usage = withAdditions(usageFromSnapshot(snap), b.additions);
  const stock = usage.length ? await db.select({ id: apItems.id, onHand: apItems.onHandQty }).from(apItems).where(and(eq(apItems.orgId, orgId), inArray(apItems.id, usage.map(u => u.itemId)))) : [];
  const onHand = new Map(stock.map(s => [s.id, num(s.onHand)]));
  const weighed = weighingsOf(b);
  // The lots on offer matter only while there is still something to weigh; once used up the screen shows what was used.
  const offers = b.consumedAt ? [] : await ownLotOffers(orgId, usage.map(u => u.itemId));
  let docNumber: string | null = null;
  if (b.entryId) {
    const [e] = await db.select({ docNumber: journalEntries.docNumber }).from(journalEntries).where(and(eq(journalEntries.id, b.entryId), eq(journalEntries.orgId, orgId))).limit(1);
    docNumber = e?.docNumber ?? null;
  }
  const added = Array.isArray(b.additions) && b.additions.length > 0;
  const blocker = consumeBlocker({ status: b.status, consumedAt: b.consumedAt, formulaId: b.formulaId, usageCount: usage.length, drained: !!b.drainedAt, added });
  return {
    hasFormula: !!b.formulaId, formula: snap ? { code: snap.code ?? "", version: snap.version ?? 1, name: snap.name ?? "" } : null,
    // Once used up there is nothing short: today's stock says nothing about a load that has already taken its share.
    lines: usage.map(u => {
      const w = weighed.get(u.itemId);
      const base = usageFromSnapshot(snap).find(x => x.itemId === u.itemId)?.qty ?? 0;
      const use = w ? roundQty(quantityToUse(base, w) + (u.qty - base)) : u.qty;
      return {
        ...u, onHand: onHand.get(u.itemId) ?? 0, short: b.consumedAt ? 0 : Math.max(0, roundQty(use - (onHand.get(u.itemId) ?? 0))),
        // What was weighed (null = the plan will be used) and how far it is from the plan.
        weighed: w ? { qty: use, picks: w.picks } : null, variance: w ? varianceOf(u.qty, use) : null,
        // Lots to pick from, in the order they would be suggested (earliest expiry first).
        lots: [...offers.filter(o => o.itemId === u.itemId)].sort((a, b2) => (a.expiryDate ?? "9999").localeCompare(b2.expiryDate ?? "9999") || (a.receivedDate ?? "").localeCompare(b2.receivedDate ?? "") || a.lotId.localeCompare(b2.lotId)),
      };
    }),
    consumed: !!b.consumedAt, consumedAt: b.consumedAt, cost: b.cost == null ? null : num(b.cost), entryId: b.entryId, docNumber,
    canConsume: blocker == null, blocker: b.consumedAt ? null : blocker,
  };
}

/** Use up the load's ingredients now. Refused in words if the load is not finished, has no formula, was already done, or stock is short. */
export async function consumeLoadIngredients(orgId: string, batchId: string, actorId: string | null) {
  const b = await loadBatch(orgId, batchId);
  const usage: Usage[] = withAdditions(usageFromSnapshot(b.snapshot as any), b.additions);
  const added = Array.isArray(b.additions) && b.additions.length > 0;
  const blocked = consumeBlocker({ status: b.status, consumedAt: b.consumedAt, formulaId: b.formulaId, usageCount: usage.length, drained: !!b.drainedAt, added });
  if (blocked) fail(blocked);

  // PLAN: read-only. A shortfall is refused by name here, before anything is claimed or written.
  const items = await loadItemCostInfo(orgId, usage.map(u => u.itemId));
  const weighed = weighingsOf(b);
  const formulaQty = new Map(usageFromSnapshot(b.snapshot as any).map(u => [u.itemId, u.qty]));
  const plans: { usage: Usage; plan: Awaited<ReturnType<typeof planIssue>>; planned: number }[] = [];
  for (const u of usage) {
    const item = items.get(u.itemId);
    if (!item) fail(`${u.itemName} no longer exists, so it cannot be used up.`);
    if (!item!.tracked) fail(`${item!.name} is not a stocked item, so there is no stock to use up. Take it off the formula or make it a stocked item.`);
    const w = weighed.get(u.itemId);
    if (w?.picks.length) {
      // What the operator weighed, from the lots they took it from, plus anything added at the bath (oldest lot first).
      // Our own lots only: a customer's lot is not offered to the planner.
      const extra = roundQty(u.qty - (formulaQty.get(u.itemId) ?? 0));
      const picks = extra > 0 ? await addOldestFirst(orgId, u.itemId, w.picks, extra) : w.picks;
      if (!picks) fail(`${item!.name}: not enough free stock for what was added at the bath. Nothing was posted.`);
      const qty = roundQty(quantityToUse(formulaQty.get(u.itemId) ?? 0, w) + extra);
      const plan = await planIssue(orgId, item!, qty, { exactPicks: picks! });
      if (plan.shortfallQty > 0) fail(`${item!.name}: ${plan.shortfallQty}${item!.baseUom ? ` ${item!.baseUom}` : ""} of what was weighed is no longer in the lots it was taken from. Weigh it again from lots that have it. Nothing was posted.`);
      plans.push({ usage: { ...u, qty }, plan, planned: u.qty });
    } else {
      plans.push({ usage: u, plan: await planIssue(orgId, item!, u.qty), planned: u.qty });
    }
  }
  const costs = plans.map(p => ({ itemName: p.usage.itemName, cost: p.plan.totalCost, costAccountId: items.get(p.usage.itemId)!.cogsAccountId!, stockAccountId: items.get(p.usage.itemId)!.assetAccountId! }));
  const total = round2(costs.reduce((s, c) => s + c.cost, 0));
  const lines = ingredientEntryLines(costs, b.batchNo);

  // CLAIM: one statement, so two clicks (or a finish and a retry) cannot both use the stock.
  const claimed = await db.update(processBatches).set({ consumedAt: new Date(), updatedAt: new Date() })
    .where(and(eq(processBatches.id, batchId), eq(processBatches.orgId, orgId), or(eq(processBatches.status, "Done"), and(eq(processBatches.status, "Running"), isNotNull(processBatches.drainedAt))), isNull(processBatches.consumedAt)))
    .returning({ id: processBatches.id });
  if (!claimed.length) fail("This batch's ingredients were just used up by someone else.");
  const release = () => db.update(processBatches).set({ consumedAt: null, updatedAt: new Date() }).where(and(eq(processBatches.id, batchId), eq(processBatches.orgId, orgId)));

  const date = new Date(b.drainedAt ?? b.endedAt ?? new Date()).toISOString().slice(0, 10);
  let entryId: string | null = null;
  try {
    if (lines.length) {
      const entry = await postJournalEntry({
        orgId, entryDate: date, memo: `${b.batchNo ?? "Batch"} dyes and chemicals used`, series: "Production", sourceType: "ProcessLoad", createdBy: actorId, lines: lines as any,
      });
      entryId = entry.id;
    }
  } catch (e) { await release(); throw e; }

  try {
    for (const p of plans) {
      await commitIssue(orgId, { itemId: p.usage.itemId, plan: p.plan, movementType: "issue_production", refType: "ProcessLoad", refId: batchId, entryId, date, createdBy: actorId, note: `${b.batchNo ?? "Batch"} ingredients` });
    }
  } catch (e) {
    // Part of the stock may have left: put it back, take the entry away, and free the claim so it can be retried.
    console.error(`[load-ingredients] issue failed after posting for batch ${batchId}; compensating`, e);
    try { await reverseInventoryByEntry(orgId, entryId ?? batchId); if (entryId) await deleteEntry(orgId, entryId); }
    catch (c) { console.error(`[load-ingredients] COMPENSATION FAILED for batch ${batchId} (entry ${entryId}): check stock against the ledger`, c); }
    await release();
    fail("The dyes and chemicals could not be used up, and nothing was changed. Try again.");
  }

  await db.update(processBatches).set({ ingredientCost: total.toFixed(4), consumptionEntryId: entryId, updatedAt: new Date() }).where(and(eq(processBatches.id, batchId), eq(processBatches.orgId, orgId)));
  return { cost: total, entryId, items: plans.map(p => ({ itemName: p.usage.itemName, planned: p.planned, qty: p.usage.qty, cost: round2(p.plan.totalCost), variance: varianceOf(p.planned, p.usage.qty) })) };
}

/**
 * Record what was actually weighed, lot by lot, for a load that has a formula and has not used its ingredients up yet (planned,
 * running or finished). An ingredient with nothing weighed is left to the plan; sending an empty list clears it all. Each lot must be
 * one of OUR OWN open lots of that item with enough free to give: a customer's lot, another item's lot or an empty one is refused.
 * A quantity far from the plan is allowed and reported (the goods are already in the bath), never blocked.
 */
export async function saveWeighing(orgId: string, batchId: string, input: unknown) {
  const b = await loadBatch(orgId, batchId);
  if (b.consumedAt) fail("This batch's ingredients have already been used up, so what was weighed can no longer change.");
  if (b.status === "Cancelled") fail("A cancelled batch takes no weighings.");
  if (!b.formulaId) fail("This batch has no formula, so there is nothing to weigh.");
  const usage = usageFromSnapshot(b.snapshot as any);
  const clean = cleanWeighing(input);
  if ("error" in clean) return fail(clean.error);
  const known = new Map(usage.map(u => [u.itemId, u]));
  for (const w of clean.lines) if (!known.has(w.itemId)) fail("One of the ingredients is not on this batch's formula.");

  const lotIds = clean.lines.flatMap(w => w.picks.map(p => p.lotId));
  const lots = lotIds.length ? await db.select().from(inventoryLots).where(and(eq(inventoryLots.orgId, orgId), inArray(inventoryLots.id, lotIds))) : [];
  const byId = new Map(lots.map(l => [l.id, l]));
  const reserved = await allocatedByLot(orgId, lotIds, null);
  for (const w of clean.lines) {
    const name = known.get(w.itemId)!.itemName;
    for (const p of w.picks) {
      const lot = byId.get(p.lotId);
      if (!lot) fail(`${name}: one of the lots was not found.`);
      if (lot!.ownerPartyId) fail(`${name}: lot ${lot!.lotNo ?? ""} belongs to a customer, so it cannot be used as an ingredient.`);
      if (lot!.itemId !== w.itemId) fail(`${name}: lot ${lot!.lotNo ?? ""} is not a lot of that item.`);
      if (lot!.status !== "Open") fail(`${name}: lot ${lot!.lotNo ?? ""} is used up.`);
      const free = Math.max(0, roundQty(num(lot!.remainingQty) - (reserved.get(lot!.id) ?? 0)));
      if (p.qty > free + 1e-6) fail(`${name}: lot ${lot!.lotNo ?? ""} has only ${free} free, not ${p.qty}.`);
    }
  }
  await db.update(processBatches).set({ ingredientActuals: clean.lines.length ? (clean.lines as any) : null, updatedAt: new Date() })
    .where(and(eq(processBatches.id, batchId), eq(processBatches.orgId, orgId), isNull(processBatches.consumedAt)));
  return { saved: clean.lines.length, lines: clean.lines.map(w => { const u = known.get(w.itemId)!; const q = quantityToUse(u.qty, w); return { itemId: w.itemId, planned: u.qty, qty: q, variance: varianceOf(u.qty, q) }; }) };
}

/**
 * Called when a load is finished: use its ingredients up if it has a formula. It NEVER throws: finishing a load is a fact of the
 * floor and must stand even if the stock records are short; the reason comes back so the screen can say so and offer a retry.
 */
export async function consumeOnFinish(orgId: string, batchId: string, actorId: string | null): Promise<{ posted: true; cost: number } | { posted: false; reason: string } | null> {
  try {
    const b = await loadBatch(orgId, batchId);
    // Already used up when the bath was drained: finishing has nothing more to do.
    if (b.consumedAt || (!b.formulaId && !(Array.isArray(b.additions) && b.additions.length))) return null;
    const r = await consumeLoadIngredients(orgId, batchId, actorId);
    return { posted: true, cost: r.cost };
  } catch (e: any) {
    if (e instanceof LedgerValidationError) return { posted: false, reason: e.message };
    console.error(`[load-ingredients] consume on finish failed for batch ${batchId}:`, e);
    return { posted: false, reason: "The dyes and chemicals could not be used up. Open the batch to try again." };
  }
}
