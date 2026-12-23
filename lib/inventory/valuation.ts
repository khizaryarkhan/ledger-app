/**
 * Perpetual inventory valuation — FIFO by cost lot.
 *
 * A LOT is a dated cost layer created when stock is received (purchase) or
 * produced (BOM build). Issuing stock (sale or production consumption) relieves
 * the oldest open lots first (FIFO) unless specific lots are picked, so every
 * unit carries the exact cost it entered at. The item's on-hand qty and value
 * are cached on ap_items and recomputed from the open lots after every change.
 *
 * neon-http has NO transactions — we plan (read-only) then commit, and always
 * recompute the cached totals from the authoritative lot rows afterwards.
 */

import { roundQty, QTY_EPSILON } from "@/lib/inventory/round";
import { lotsForIssue } from "@/lib/dyeing/ownership";
import { LedgerValidationError } from "@/lib/ledger";
import { db } from "@/db";
import { apItems, customerDeliveries, customerDeliveryLines, inventoryLots, inventoryMovements, lotAllocations, itemSupplierSkus, processBatches, processBatchLots, clientReceipts, reworkLines } from "@/db/schema";
import { and, eq, asc, sql, inArray, or } from "drizzle-orm";
import { kindOf, itemCanBeSold, itemCanBePurchased } from "@/lib/inventory/item-kinds";
import { resolveItemAccounts, unmappedMessage, AccountMappingError, type ResolvedItemAccounts } from "@/lib/accounting/account-roles-server";
import { nextDocNumber, resolveDocNumber } from "@/lib/accounting/numbering";
import {
  resolveLocationId, ensureDefaultLocation, placementsForLots, placeQty, takeQty,
  type LotPlacement,
} from "@/lib/inventory/locations";

// n4 = money at numeric(_,4) (movement totalCost, cached invValue).
// nQty = QUANTITY at numeric(_,6) — widened by migration 0088 so a 5th and 6th
// decimal survive the write. These were the same helper until then, which is
// exactly why entering 10.12345 kg silently stored 10.1235.
// n6 = unit cost / rate at numeric(_,6).
const n4 = (n: number) => (Math.round((Number(n) || 0) * 1e4) / 1e4).toFixed(4);
const nQty = (n: number) => (Math.round((Number(n) || 0) * 1e6) / 1e6).toFixed(6);
const n6 = (n: number) => (Math.round((Number(n) || 0) * 1e6) / 1e6).toFixed(6);
const num = (v: any) => Number(v ?? 0);

export type ItemCostInfo = {
  id: string; name: string; productType: string; baseUom: string | null;
  tracked: boolean; lotTracked: boolean;
  // For a TRACKED item these are RESOLVED, not read off the item: the posting
  // group's role (inventory / COGS / sales for the group's type), with a
  // validated item-level override on top — lib/accounting/account-roles-server.ts.
  // For an untracked item they are the item's own fields, as before.
  assetAccountId: string | null; cogsAccountId: string | null;
  // Revenue/expense accounts the item is configured to post through. Carried
  // here so document posting can DERIVE a line's account from its item rather
  // than trusting whatever account the client sent (lib/accounting/documents.ts).
  incomeAccountId: string | null; expenseAccountId: string | null;
  unitCost: number | null;
  /** Every role of the item's posting group (tracked items only). */
  accounts: ResolvedItemAccounts | null;
  /** Resolved per-item switches (item-kinds.ts itemCanBeSold / itemCanBePurchased). */
  canBeSold: boolean;
  canBePurchased: boolean;
};

/**
 * Load costing metadata for a set of item ids — and, for tracked items, the
 * accounts their posting group resolves to.
 *
 * This is also the BLOCK (R-03): every stock-moving path loads its items
 * through here, so a tracked item whose group still has an unmapped role is
 * refused before anything is planned or posted. One choke point, like
 * resolveLocationId for tenancy, rather than a check in each poster that the
 * next poster forgets.
 */
export async function loadItemCostInfo(orgId: string, itemIds: string[]): Promise<Map<string, ItemCostInfo>> {
  const ids = [...new Set(itemIds.filter(Boolean))];
  const map = new Map<string, ItemCostInfo>();
  if (!ids.length) return map;
  const rows = await db.select().from(apItems).where(and(eq(apItems.orgId, orgId), inArray(apItems.id, ids)));
  const resolved = await resolveItemAccounts(orgId, rows);
  for (const r of rows) {
    const acc = resolved.get(r.id) ?? null;
    if (acc && acc.unmapped.length) throw new AccountMappingError(unmappedMessage(r.name, acc.groupName, acc.unmapped));
    map.set(r.id, {
      id: r.id, name: r.name, productType: r.productType, baseUom: r.baseUom,
      tracked: kindOf(r.productType).tracked, lotTracked: !!r.lotTracked,
      assetAccountId: acc ? acc.assetAccountId : (r.assetAccountId ?? null),
      cogsAccountId: acc ? acc.cogsAccountId : (r.cogsAccountId ?? null),
      incomeAccountId: acc ? acc.incomeAccountId : (r.incomeAccountId ?? null),
      expenseAccountId: r.expenseAccountId ?? null,
      unitCost: r.unitCost != null ? Number(r.unitCost) : null,
      accounts: acc,
      canBeSold: itemCanBeSold(r), canBePurchased: itemCanBePurchased(r),
    });
  }
  return map;
}

/** Recompute cached on-hand qty & value from the item's OPEN lots. Authoritative. */
export async function recalcItemCache(orgId: string, itemId: string): Promise<void> {
  // OWN stock only: goods a customer owns are not our asset, so they are left out of the cached on-hand
  // quantity and value (which must tie to the ledger). They are read from the lots directly.
  const lots = await db.select({ rem: inventoryLots.remainingQty, cost: inventoryLots.unitCost })
    .from(inventoryLots)
    .where(and(eq(inventoryLots.orgId, orgId), eq(inventoryLots.itemId, itemId), eq(inventoryLots.status, "Open"), sql`${inventoryLots.ownerPartyId} is null`));
  let qty = 0, val = 0;
  for (const l of lots) { const q = num(l.rem); qty += q; val += q * num(l.cost); }
  await db.update(apItems).set({ onHandQty: nQty(qty), invValue: n4(val), updatedAt: new Date() })
    .where(and(eq(apItems.id, itemId), eq(apItems.orgId, orgId)));
}

/** On-hand base qty & value per stock SKU (and SKU-less base stock) for an item. */
export async function onHandBySku(orgId: string, itemId: string): Promise<Map<string | null, { qty: number; value: number }>> {
  const lots = await db.select({ skuId: inventoryLots.skuId, rem: inventoryLots.remainingQty, cost: inventoryLots.unitCost })
    .from(inventoryLots)
    .where(and(eq(inventoryLots.orgId, orgId), eq(inventoryLots.itemId, itemId), eq(inventoryLots.status, "Open"), sql`${inventoryLots.ownerPartyId} is null`));
  const map = new Map<string | null, { qty: number; value: number }>();
  for (const l of lots) {
    const key = l.skuId ?? null; const q = num(l.rem);
    const cur = map.get(key) ?? { qty: 0, value: 0 };
    cur.qty += q; cur.value += q * num(l.cost);
    map.set(key, cur);
  }
  return map;
}

export type IssuePick = {
  lotId: string | null; lotNo: string | null; qty: number; unitCost: number;
  // Which physical location this slice leaves from. null means either a
  // shortfall pick (no stock at all — costed at fallback) or stock on a lot
  // that carries no placement row. See `unlocated` below.
  locationId: string | null;
};
export type IssuePlan = {
  itemId: string; qty: number; totalCost: number; picks: IssuePick[]; shortfallQty: number;
  /**
   * Quantity drawn from lots whose placement rows do not account for their
   * remaining balance. That is an integrity break (the reconciliation check
   * reports it), but it must not stop stock physically leaving the building, so
   * it is drawn and flagged rather than refused.
   */
  unlocatedQty: number;
};

export type IssueOptions = {
  /** Specific-identification: restrict to these lots (production lot picking). */
  restrictLotIds?: string[];
  /** Stock SKU when the transaction names one; RM issues pass none. */
  skuId?: string | null;
  /**
   * Issue only from this location. Already validated by the caller through
   * resolveLocationId() — planning does not re-check tenancy, because nothing
   * here writes.
   */
  locationId?: string | null;
  /**
   * Take EXACTLY these lot quantities (MO completion: the lots production
   * allocated). No FIFO, no substitution, and no fallback cost — anything a lot
   * cannot supply comes back as shortfallQty for the caller to refuse.
   */
  exactPicks?: { lotId: string; qty: number }[];
  /** The MO whose own allocations may be consumed; everyone else's are off limits. */
  forMoId?: string | null;
  /**
   * Ignore allocations entirely. Only a stock TRANSFER passes this: moving an
   * allocated lot to another shelf changes where it is, not whose it is, and
   * the allocation stays on the lot.
   */
  ignoreAllocations?: boolean;
  /**
   * Draw from THIS customer's goods instead of our own. Left out by every ordinary path, which therefore
   * can never see customer-owned lots (lotsForIssue is the one rule). Only owner-aware paths name one.
   */
  forOwnerId?: string | null;
};

/**
 * Quantity of each lot HELD: reserved for manufacturing orders other than `exceptMoId`, plus planned in machine
 * loads that have not been cancelled (0160). Both mean "on hand but spoken for", so one function answers it for
 * every reader (issue planning, MO allocation, counts, write-downs, re-lots, receipt voids).
 */
export async function allocatedByLot(orgId: string, lotIds: string[], exceptMoId?: string | null): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (!lotIds.length) return out;
  const rows = await db.select({ lotId: lotAllocations.lotId, moId: lotAllocations.moId, qty: lotAllocations.qty })
    .from(lotAllocations).where(and(eq(lotAllocations.orgId, orgId), inArray(lotAllocations.lotId, lotIds)));
  for (const r of rows) {
    if (exceptMoId && r.moId === exceptMoId) continue;
    out.set(r.lotId, (out.get(r.lotId) ?? 0) + num(r.qty));
  }
  const planned = await db.select({ lotId: processBatchLots.lotId, qty: processBatchLots.qty })
    .from(processBatchLots).innerJoin(processBatches, eq(processBatches.id, processBatchLots.batchId))
    // A RE-RUN (0162) reprocesses goods the original load already holds, so it never holds them a second time.
    .where(and(eq(processBatchLots.orgId, orgId), inArray(processBatchLots.lotId, lotIds), inArray(processBatches.status, ["Planned", "Running", "Done"]), sql`(${processBatches.rerunOfId} is null or ${processBatches.fromReturn})`));
  // What machine loads hold on each lot, less what customer deliveries (0163) have already handed back: goods delivered no
  // longer hold their share. Only looked up when a load holds something, so a tenant with no deliveries sees no difference.
  const loadHold = new Map<string, number>();
  for (const r of planned) loadHold.set(r.lotId, (loadHold.get(r.lotId) ?? 0) + num(r.qty));
  if (loadHold.size) {
    const handedBack = await db.select({ lotId: customerDeliveryLines.lotId, qty: sql<string>`sum(${customerDeliveryLines.releasedQty})` })
      .from(customerDeliveryLines).innerJoin(customerDeliveries, eq(customerDeliveries.id, customerDeliveryLines.deliveryId))
      .where(and(eq(customerDeliveryLines.orgId, orgId), inArray(customerDeliveryLines.lotId, [...loadHold.keys()]), eq(customerDeliveries.status, "Posted")))
      .groupBy(customerDeliveryLines.lotId);
    for (const r of handedBack) loadHold.set(r.lotId, Math.max(0, (loadHold.get(r.lotId) ?? 0) - num(r.qty)));
  }
  for (const [lotId, q] of loadHold) out.set(lotId, (out.get(lotId) ?? 0) + q);
  // Goods a customer sent back for rework (0175) and not yet in a rework batch are spoken for too: only that batch may take them.
  const returned = await db.select({
    lotId: reworkLines.lotId, weight: reworkLines.weightReceived,
    planned: sql<string>`coalesce((select sum(pb.planned_qty) from process_batches pb where pb.rework_line_id = rework_lines.id and pb.from_return and pb.status <> 'Cancelled'), 0)`,
  }).from(reworkLines).innerJoin(clientReceipts, eq(clientReceipts.id, reworkLines.receiptId))
    .where(and(eq(reworkLines.orgId, orgId), inArray(reworkLines.lotId, lotIds), eq(clientReceipts.status, "Posted")));
  for (const r of returned) {
    const waiting = num(r.weight) - num(r.planned);
    if (waiting > 0) out.set(r.lotId, (out.get(r.lotId) ?? 0) + waiting);
  }
  return out;
}

/**
 * Plan a FIFO issue (read-only).
 *
 * FIFO is decided by LOT (oldest cost layer first) and location only ever
 * narrows what is reachable inside a lot — it never reorders the layers. That
 * ordering is what makes the cost deterministic, and it is the property the
 * whole valuation model rests on.
 *
 * Within one lot, slices are taken in location-code order so a plan built twice
 * from the same data picks the same way.
 *
 * Stock in a non-issuable location (Quarantine) is never picked by FIFO. It has
 * not been released, and consuming it silently is precisely the mistake that
 * location type exists to prevent. Naming such a location explicitly is refused
 * earlier, by resolveLocationId({ forIssue: true }).
 */
export async function planIssue(
  orgId: string,
  item: ItemCostInfo,
  qty: number,
  opts: IssueOptions = {},
): Promise<IssuePlan> {
  const want = Math.max(0, Number(qty) || 0);
  const picks: IssuePick[] = [];
  const empty: IssuePlan = { itemId: item.id, qty: 0, totalCost: 0, picks, shortfallQty: 0, unlocatedQty: 0 };
  const { restrictLotIds, skuId, locationId, exactPicks, forMoId, ignoreAllocations } = opts;
  // Exact picks carry their own quantities; `qty` is not what decides them.
  if (want === 0 && !exactPicks?.length) return empty;

  let lots = await db.select().from(inventoryLots)
    .where(and(eq(inventoryLots.orgId, orgId), eq(inventoryLots.itemId, item.id), eq(inventoryLots.status, "Open")))
    .orderBy(asc(inventoryLots.receivedDate), asc(inventoryLots.createdAt));
  // Scope to a stock SKU when the transaction names one (FP/SI sold by pack);
  // RM issues pass no skuId and draw from the item's (SKU-less) base lots.
  lots = lotsForIssue(lots, opts.forOwnerId ?? null);   // own stock only, unless an owner is named
  if (skuId) lots = lots.filter(l => l.skuId === skuId);
  if (restrictLotIds?.length) { const set = new Set(restrictLotIds); lots = lots.filter(l => set.has(l.id)); }
  if (exactPicks) return planExact(orgId, item, lots, exactPicks, forMoId ?? null);
  if (!lots.length) refuseShortfall(item, want, 0, 0, locationId ?? null);

  const placements = await placementsForLots(orgId, lots.map(l => l.id));
  // Stock allocated to a manufacturing order is on hand but not ISSUABLE: it
  // is spoken for. FIFO, a shipment, a sale or a job-work dispatch must not
  // take it out from under the order that reserved it.
  const reserved = ignoreAllocations ? new Map<string, number>() : await allocatedByLot(orgId, lots.map(l => l.id), forMoId ?? null);

  let remaining = want, cost = 0, unlocated = 0;
  for (const lot of lots) {
    if (remaining <= 0) break;
    const lotRemaining = roundQty(num(lot.remainingQty) - (reserved.get(lot.id) ?? 0));
    if (lotRemaining <= 0) continue;
    const unitCost = num(lot.unitCost);

    const slices = reachableSlices(placements.get(lot.id) ?? [], lotRemaining, locationId ?? null);
    for (const slice of slices) {
      if (remaining <= 0) break;
      const take = Math.min(slice.qty, remaining);
      if (take <= 0) continue;
      picks.push({ lotId: lot.id, lotNo: lot.lotNo, qty: take, unitCost, locationId: slice.locationId });
      if (slice.locationId === null) unlocated += take;
      cost += take * unitCost;
      remaining -= take;
    }
  }

  const shortfallQty = roundQty(remaining);
  // No stock, no issue. This used to fill the gap with a lot-less pick costed
  // at the item's TYPED purchase price and let it through — so a sale or a
  // build could take out more than existed, the GL was credited for stock that
  // never was, and stock and GL drifted apart with nothing to show where
  // (GAP_REPORT P-rule "shortfall consumption"). Stock is issued from lots or
  // not at all.
  if (shortfallQty > QTY_EPSILON) {
    const reservedHere = roundQty([...reserved.values()].reduce((sm, v) => sm + v, 0));
    refuseShortfall(item, want, roundQty(want - shortfallQty), reservedHere, locationId ?? null);
  }
  return {
    itemId: item.id, qty: want,
    totalCost: Math.round(cost * 1e4) / 1e4,
    picks, shortfallQty,
    unlocatedQty: roundQty(unlocated),
  };
}

/**
 * Exact lot quantities (MO completion). Each pick is taken from its own lot at
 * that lot's cost, from wherever in the building the lot sits (issuable
 * locations only). What a lot cannot supply — because it was issued since it
 * was allocated, or another order holds it — is reported as shortfall with no
 * cost row: the caller refuses the whole completion rather than invent a cost.
 */
async function planExact(orgId: string, item: ItemCostInfo, lots: (typeof inventoryLots.$inferSelect)[], exact: { lotId: string; qty: number }[], forMoId: string | null): Promise<IssuePlan> {
  const byId = new Map(lots.map(l => [l.id, l]));
  const ids = exact.map(p => p.lotId).filter(id => byId.has(id));
  const placements = await placementsForLots(orgId, ids);
  const reserved = await allocatedByLot(orgId, ids, forMoId);
  const picks: IssuePick[] = [];
  let want = 0, cost = 0, short = 0, unlocated = 0;
  for (const p of exact) {
    const q = roundQty(Math.max(0, Number(p.qty) || 0));
    if (q <= 0) continue;
    want += q;
    const lot = byId.get(p.lotId);
    if (!lot) { short += q; continue; }
    const avail = roundQty(num(lot.remainingQty) - (reserved.get(lot.id) ?? 0));
    let left = q;
    for (const slice of reachableSlices(placements.get(lot.id) ?? [], Math.max(0, avail), null)) {
      if (left <= 0) break;
      const take = Math.min(slice.qty, left);
      if (take <= 0) continue;
      picks.push({ lotId: lot.id, lotNo: lot.lotNo, qty: take, unitCost: num(lot.unitCost), locationId: slice.locationId });
      if (slice.locationId === null) unlocated += take;
      cost += take * num(lot.unitCost);
      left = roundQty(left - take);
    }
    short += Math.max(0, left);
  }
  return {
    itemId: item.id, qty: roundQty(want),
    totalCost: Math.round(cost * 1e4) / 1e4,
    picks, shortfallQty: roundQty(short), unlocatedQty: roundQty(unlocated),
  };
}

function refuseShortfall(item: ItemCostInfo, want: number, available: number, reserved: number, locationId: string | null): never {
  const uom = item.baseUom ? ` ${item.baseUom}` : "";
  throw new LedgerValidationError(
    `${item.name}: only ${roundQty(available)}${uom} of the ${roundQty(want)}${uom} needed is available${locationId ? " at the selected location" : ""}`
    + (reserved > 0 ? ` (${reserved}${uom} more is held for manufacturing orders or machine batches)` : "")
    + ". Receive, produce or transfer the stock first — nothing was posted.",
  );
}

export type Slice = { locationId: string | null; qty: number };

/**
 * What of a lot's remaining balance can this issue actually reach, in pick order.
 *
 * Exported for tests: this is the whole rule that decides which physical stock
 * an issue may touch, and it is pure, so it is the one part of the
 * location-aware engine that can be proven without a database.
 *
 * `placements` arrives ordered by location code (placementsForLots), which is
 * what makes an unscoped pick reproducible.
 */
export function reachableSlices(placements: LotPlacement[], lotRemaining: number, locationId: string | null): Slice[] {
  if (locationId) {
    // Scoped: only that location, and only up to what the lot still holds —
    // a placement row larger than the lot's remaining balance is drift, and
    // honouring it would let an issue relieve stock the lot does not have.
    const p = placements.find(x => x.locationId === locationId);
    if (!p) return [];
    return [{ locationId, qty: Math.min(p.qty, lotRemaining) }];
  }

  const slices: Slice[] = [];
  let budget = lotRemaining;
  for (const p of placements) {
    if (budget <= 0) break;
    if (!p.issuable) continue;   // Quarantine and friends are not reachable by FIFO
    const q = Math.min(p.qty, budget);
    if (q <= 0) continue;
    slices.push({ locationId: p.locationId, qty: q });
    budget -= q;
  }

  // Anything the placement rows do not account for. Held stock that nobody can
  // say where it is, is still held stock — draw it, mark it, and let the
  // reconciliation check be the thing that complains.
  const placed = placements.reduce((s, p) => s + p.qty, 0);
  const gap = roundQty(lotRemaining - placed);
  if (gap > 0) slices.push({ locationId: null, qty: gap });

  return slices;
}

export type ReceiptInput = {
  itemId: string; qty: number; unitCost: number;
  skuId?: string | null;           // stock SKU (item_skus) for SI/FP; null = base-UoM (RM)
  // The item's productType (apItems.productType) — required to resolve the
  // lot code: FinishedProduct/WorkInProgress always get a system-generated
  // code (lotNo below is ignored for them); StockItem/RawMaterial use lotNo
  // as a suggested default the caller pre-filled, overridable by the user.
  productType: string;
  lotNo?: string | null; expiryDate?: string | null; supplierId?: string | null;
  /** GS1 lot data beside the expiry (0091). supplierBatchNo is the supplier's AI (10) as printed — never lotNo. */
  supplierBatchNo?: string | null; productionDate?: string | null; bestBeforeDate?: string | null;
  /** The supplier SKU (item_supplier_skus) this stock was bought as. Null when the caller has none: no-PO receipts, counts, opening stock, production. */
  supplierSkuId?: string | null;
  sourceType?: "purchase" | "production" | "opening" | "adjustment" | "jobwork" | "customer" | "relot" | "rework";
  /**
   * Set only for goods a customer owns (receipt of customer-owned stock, or a re-lot of such a lot). The lot
   * is then costed at ZERO whatever unitCost says: it is not our asset and must carry no value.
   */
  ownerPartyId?: string | null;
  sourceLotNo?: string | null; packageCount?: number | null; grossQty?: number | null;
  altQty?: number | null; altUom?: string | null; descriptor?: string | null;
  receivedDate: string; refType: string; refId: string; entryId?: string | null;
  createdBy?: string | null; note?: string | null;
  /**
   * Where the stock physically lands. Required as a property (so every call
   * site had to decide) but nullable as a value, which resolves to the org
   * default — that is what keeps a caller who genuinely has no choice to offer,
   * such as an opening-balance import, working.
   *
   * The id is validated against this org before use; never write it straight
   * onto a lot.
   */
  locationId: string | null;
};

/**
 * Resolve the lot code to actually store. FP/WIP: always system-generated,
 * a real, unique, immutable identifier — never the caller's input (matches
 * the UI, which doesn't offer an editable field for these kinds). SI/RM: the
 * caller's input is itself expected to already be a system-suggested default
 * (peekDocNumber against the LotSIRM series) that the user may have
 * overwritten with a supplier's own batch number — resolveDocNumber records
 * whichever was used and advances the series past it either way.
 */
async function resolveLotNo(orgId: string, productType: string, requested?: string | null): Promise<string> {
  const isFPWIP = ["FinishedProduct", "WorkInProgress"].includes(kindOf(productType).kind);
  if (isFPWIP) return nextDocNumber(orgId, "LotFPWIP");
  return resolveDocNumber(orgId, "LotSIRM", requested);
}

/** Commit a stock receipt: create a lot + placement + movement, refresh the item cache. Returns the lot id. */
export async function commitReceipt(orgId: string, r: ReceiptInput): Promise<string> {
  const qty = Math.max(0, Number(r.qty) || 0);
  // Customer-owned goods never carry a cost, whatever the caller passed.
  const unitCost = r.ownerPartyId ? 0 : Math.max(0, Number(r.unitCost) || 0);
  // Resolved BEFORE the lot is written. If the caller supplied a location that
  // is not theirs, inactive, or unknown, this throws and nothing has been
  // created — rather than leaving a lot behind with nowhere to put it.
  const locationId = await resolveLocationId(orgId, r.locationId, { label: "Receiving location" });
  const lotNo = await resolveLotNo(orgId, r.productType, r.lotNo);
  // A supplier SKU that no longer exists must not fail the receipt (the foreign key would, and callers swallow
  // that, leaving stock with no lot): record it only when it is a real SKU of THIS item, else leave it unknown.
  let supplierSkuId: string | null = null;
  if (r.supplierSkuId) {
    const [sku] = await db.select({ id: itemSupplierSkus.id }).from(itemSupplierSkus)
      .where(and(eq(itemSupplierSkus.id, r.supplierSkuId), eq(itemSupplierSkus.orgId, orgId), eq(itemSupplierSkus.itemId, r.itemId))).limit(1);
    supplierSkuId = sku?.id ?? null;
  }
  const [lot] = await db.insert(inventoryLots).values({
    orgId, itemId: r.itemId, skuId: r.skuId ?? null,
    lotNo,
    sourceType: r.sourceType ?? "purchase", sourceId: r.entryId ?? r.refId,
    supplierId: r.supplierId ?? null, supplierSkuId,
    receivedDate: r.receivedDate, expiryDate: r.expiryDate ?? null,
    supplierBatchNo: r.supplierBatchNo?.trim().slice(0, 64) || null,
    productionDate: r.productionDate || null, bestBeforeDate: r.bestBeforeDate || null,
    origQty: nQty(qty), remainingQty: nQty(qty), unitCost: n6(unitCost),
    status: qty > 0 ? "Open" : "Depleted", note: r.note ?? null,
    ownerPartyId: r.ownerPartyId ?? null,
    sourceLotNo: r.sourceLotNo?.trim().slice(0, 64) || null,
    packageCount: r.packageCount ?? null,
    grossQty: r.grossQty != null ? nQty(r.grossQty) : null,
    altQty: r.altQty != null ? nQty(r.altQty) : null,
    altUom: r.altUom?.trim().slice(0, 16) || null,
    descriptor: r.descriptor?.trim().slice(0, 128) || null,
  } as any).returning({ id: inventoryLots.id });

  // Place it. A zero-quantity lot gets no placement row: "no rows" is how the
  // invariant expresses zero, so an empty lot is already consistent.
  if (qty > 0) await placeQty(orgId, lot.id, locationId, qty);

  await db.insert(inventoryMovements).values({
    orgId, itemId: r.itemId, skuId: r.skuId ?? null, lotId: lot.id, movementType: r.sourceType === "production" ? "produce" : r.sourceType === "jobwork" ? "jobwork_receipt" : r.sourceType === "relot" ? "relot_in" : "receipt",
    qty: nQty(qty), unitCost: n6(unitCost), totalCost: n4(qty * unitCost),
    toLocationId: locationId,
    refType: r.refType, refId: r.refId, entryId: r.entryId ?? null,
    movementDate: r.receivedDate, note: r.note ?? null, createdBy: r.createdBy ?? null,
  } as any);
  await recalcItemCache(orgId, r.itemId);
  return lot.id;
}

export type IssueCommit = {
  itemId: string; plan: IssuePlan; movementType: "issue_sale" | "issue_production" | "adjustment" | "issue_jobwork" | "return_purchase";
  skuId?: string | null;
  refType: string; refId: string; entryId?: string | null; date: string; createdBy?: string | null; note?: string | null;
};

/** Commit a planned issue: relieve the picked lots + placements, write movements, refresh cache. */
export async function commitIssue(orgId: string, c: IssueCommit): Promise<void> {
  for (const p of c.plan.picks) {
    let fromLocationId = p.locationId;

    if (p.lotId) {
      // Guarded decrement — never drive a lot negative if a concurrent write moved it.
      await db.update(inventoryLots).set({
        remainingQty: sql`greatest(${inventoryLots.remainingQty} - ${nQty(p.qty)}, 0)`,
        status: sql`case when ${inventoryLots.remainingQty} - ${nQty(p.qty)} <= 0 then 'Depleted' else 'Open' end`,
      }).where(and(eq(inventoryLots.id, p.lotId), eq(inventoryLots.orgId, orgId)));

      if (p.locationId) {
        // The lot's balance has already gone down, so the placement MUST come
        // down by the same amount or the two disagree. The plan was read moments
        // ago and a concurrent issue may have emptied the row since — so take
        // what is there, then spill the rest across the lot's other placements
        // rather than leaving the difference stranded.
        const taken = await takeQty(orgId, p.lotId, p.locationId, p.qty);
        const short = roundQty(p.qty - taken);
        if (short > 0) {
          const spilled = await spillTake(orgId, p.lotId, short, p.locationId);
          if (spilled < short) {
            // Genuinely unplaceable: the lot's placements no longer cover its
            // balance. Loud, because the reconciliation check will report the
            // drift later and this line is what explains how it got there.
            console.error(
              `[inventory] placement shortfall: lot=${p.lotId} location=${p.locationId} ` +
              `wanted=${p.qty} taken=${taken} spilled=${spilled} ref=${c.refType}:${c.refId}`,
            );
          }
        }
      }
    } else {
      fromLocationId = null;   // shortfall pick — nothing physically left anywhere
    }

    await db.insert(inventoryMovements).values({
      orgId, itemId: c.itemId, skuId: c.skuId ?? null, lotId: p.lotId, movementType: c.movementType,
      qty: nQty(-p.qty), unitCost: n6(p.unitCost), totalCost: n4(-(p.qty * p.unitCost)),
      fromLocationId: fromLocationId ?? null,
      refType: c.refType, refId: c.refId, entryId: c.entryId ?? null,
      movementDate: c.date, note: p.lotId ? c.note ?? null : (c.note ? `${c.note} (no stock — costed at fallback)` : "No stock on hand — costed at fallback"),
      createdBy: c.createdBy ?? null,
    } as any);
  }
  await recalcItemCache(orgId, c.itemId);
}

/**
 * Take `qty` from a lot's placements other than `exceptLocationId`, in
 * location-code order. Used only to absorb a concurrent-write shortfall in
 * commitIssue. Returns how much it managed to take.
 */
async function spillTake(orgId: string, lotId: string, qty: number, exceptLocationId: string): Promise<number> {
  const placements = (await placementsForLots(orgId, [lotId])).get(lotId) ?? [];
  let need = qty, got = 0;
  for (const p of placements) {
    if (need <= 0) break;
    if (p.locationId === exceptLocationId) continue;
    const taken = await takeQty(orgId, lotId, p.locationId, Math.min(p.qty, need));
    got += taken; need -= taken;
  }
  return roundQty(got);
}

/**
 * Undo all inventory movements a document created (by entry id) — for
 * delete / edit-then-reapply. Restores issued lots and removes receipt
 * lots. Refuses when a receipt lot has already been partly sold/consumed
 * downstream (its cost can't be cleanly unwound — delete the later doc first).
 */
export async function reverseInventoryByEntry(orgId: string, entryId: string): Promise<void> {
  // Match by entryId OR refId: a zero-cost receipt/shipment/build posts no GL
  // entry, so its movements carry entryId=null and refId=<event id>. The caller
  // passes entryId ?? <event id>, so keying on either finds them.
  const moves = await db.select().from(inventoryMovements)
    .where(and(eq(inventoryMovements.orgId, orgId), or(eq(inventoryMovements.entryId, entryId), eq(inventoryMovements.refId, entryId))));
  if (!moves.length) return;

  const affected = new Set<string>();
  // 1. Guard receipt/produce lots that have already been drawn down.
  const receiptLotIds = moves.filter(m => (m.movementType === "receipt" || m.movementType === "produce") && m.lotId).map(m => m.lotId!) as string[];
  if (receiptLotIds.length) {
    const lots = await db.select().from(inventoryLots)
      .where(and(eq(inventoryLots.orgId, orgId), inArray(inventoryLots.id, receiptLotIds)));
    for (const lot of lots) {
      if (num(lot.remainingQty) < num(lot.origQty)) {
        throw new Error("Inventory received/produced by this document has already been sold or consumed. Delete the later transaction(s) first.");
      }
    }
  }

  // 2. Undo each movement.
  for (const m of moves) {
    affected.add(m.itemId);
    const isReceiptish = m.movementType === "receipt" || m.movementType === "produce" || m.movementType === "jobwork_receipt";

    if (isReceiptish && m.lotId) {
      // Deleting the lot takes its placement rows with it — the FK on
      // inventory_lot_locations.lot_id is ON DELETE CASCADE precisely so a
      // voided receipt cannot leave an orphaned placement behind for the
      // reconciliation check to find.
      await db.delete(inventoryLots).where(and(eq(inventoryLots.id, m.lotId), eq(inventoryLots.orgId, orgId)));
    } else if (m.movementType === "transfer" && m.lotId) {
      // A transfer changed no balance, only where it sits: put it back.
      const moved = Math.abs(num(m.qty));
      if (m.toLocationId) await takeQty(orgId, m.lotId, m.toLocationId, moved);
      if (m.fromLocationId) await placeQty(orgId, m.lotId, m.fromLocationId, moved);
    } else if (m.movementType === "revalue" && m.lotId) {
      // A revaluation moved the lot's unit cost; move it back by the same step.
      await db.update(inventoryLots).set({ unitCost: sql`${inventoryLots.unitCost} - ${n6(num(m.unitCost))}` })
        .where(and(eq(inventoryLots.id, m.lotId), eq(inventoryLots.orgId, orgId)));
    } else if (m.lotId && num(m.qty) > 0) {
      // Stock that CAME BACK into an existing lot (a customer return, a count
      // gain): take it out again — refused if it has since been issued.
      const q = num(m.qty);
      const [lot] = await db.select().from(inventoryLots).where(and(eq(inventoryLots.id, m.lotId), eq(inventoryLots.orgId, orgId))).limit(1);
      if (!lot || num(lot.remainingQty) + QTY_EPSILON < q) {
        throw new Error("Stock returned or counted into a lot by this document has since been issued. Delete the later transaction(s) first.");
      }
      const left = roundQty(num(lot.remainingQty) - q);
      await db.update(inventoryLots).set({ remainingQty: nQty(left), status: left > QTY_EPSILON ? "Open" : "Depleted" })
        .where(and(eq(inventoryLots.id, m.lotId), eq(inventoryLots.orgId, orgId)));
      if (m.toLocationId) await takeQty(orgId, m.lotId, m.toLocationId, q);
    } else if (m.lotId) {
      // Issue — put the qty back on the lot, reopen it, and return it to the
      // location it left from.
      const back = Math.abs(num(m.qty));
      await db.update(inventoryLots).set({
        remainingQty: sql`${inventoryLots.remainingQty} + ${nQty(back)}`, status: "Open",
      }).where(and(eq(inventoryLots.id, m.lotId), eq(inventoryLots.orgId, orgId)));

      // Movements written before locations existed carry no from_location_id
      // (migration 0087 deliberately did not invent one). The lot's balance has
      // just gone UP, so a placement must go up with it or the invariant breaks
      // — the org default is the only defensible destination, and a placement
      // that is merely imprecise is better than stock the system cannot locate
      // at all.
      const restoreTo = m.fromLocationId ?? await ensureDefaultLocation(orgId);
      await placeQty(orgId, m.lotId, restoreTo, back);
    }
  }
  await db.delete(inventoryMovements).where(and(eq(inventoryMovements.orgId, orgId), or(eq(inventoryMovements.entryId, entryId), eq(inventoryMovements.refId, entryId))));
  for (const itemId of affected) await recalcItemCache(orgId, itemId);
}

/**
 * Put quantities BACK into existing lots (a customer return to its original
 * lot, a stock-count gain). The lot keeps its identity and its cost — a return
 * is the same stock coming home, not a new receipt — and reopens if it was
 * depleted. Placement goes to `locationId` (resolved by the caller) or the org
 * default.
 */
export async function commitLotIncrease(orgId: string, c: {
  itemId: string; picks: { lotId: string; qty: number; unitCost: number }[];
  movementType: "return_sale" | "adjustment"; refType: string; refId: string; entryId?: string | null;
  date: string; createdBy?: string | null; note?: string | null; locationId: string | null;
}): Promise<void> {
  const where = c.locationId ?? await ensureDefaultLocation(orgId);
  for (const p of c.picks) {
    const q = roundQty(p.qty);
    if (q <= 0) continue;
    await db.update(inventoryLots).set({ remainingQty: sql`${inventoryLots.remainingQty} + ${nQty(q)}`, status: "Open" })
      .where(and(eq(inventoryLots.id, p.lotId), eq(inventoryLots.orgId, orgId)));
    await placeQty(orgId, p.lotId, where, q);
    await db.insert(inventoryMovements).values({
      orgId, itemId: c.itemId, lotId: p.lotId, movementType: c.movementType,
      qty: nQty(q), unitCost: n6(p.unitCost), totalCost: n4(q * p.unitCost), toLocationId: where,
      refType: c.refType, refId: c.refId, entryId: c.entryId ?? null, movementDate: c.date, note: c.note ?? null, createdBy: c.createdBy ?? null,
    } as any);
  }
  await recalcItemCache(orgId, c.itemId);
}

/**
 * Change a lot's unit cost by `deltaTotal` spread over what it still holds —
 * a supplier's invoice price difference on stock still in the lot, or a
 * write-down. Stock already issued is not touched: its cost is history.
 * Logged as a zero-quantity `revalue` movement carrying the per-unit step, so
 * a void moves the cost back exactly and as-at valuation sees the change.
 */
export async function revalueLot(orgId: string, c: {
  lotId: string; deltaTotal: number; refType: string; refId: string; entryId?: string | null;
  date: string; createdBy?: string | null; note?: string | null;
}): Promise<{ deltaUnit: number }> {
  const [lot] = await db.select().from(inventoryLots).where(and(eq(inventoryLots.id, c.lotId), eq(inventoryLots.orgId, orgId))).limit(1);
  if (!lot) throw new LedgerValidationError("Lot not found.");
  const rem = num(lot.remainingQty);
  if (rem <= QTY_EPSILON) throw new LedgerValidationError(`Lot ${lot.lotNo ?? ""} holds nothing to revalue.`);
  const deltaUnit = Math.round((c.deltaTotal / rem) * 1e6) / 1e6;
  if (num(lot.unitCost) + deltaUnit < -1e-6) throw new LedgerValidationError(`That would take lot ${lot.lotNo ?? ""} below zero cost.`);
  await db.update(inventoryLots).set({ unitCost: sql`${inventoryLots.unitCost} + ${n6(deltaUnit)}` })
    .where(and(eq(inventoryLots.id, c.lotId), eq(inventoryLots.orgId, orgId)));
  await db.insert(inventoryMovements).values({
    orgId, itemId: lot.itemId, lotId: lot.id, movementType: "revalue",
    qty: nQty(0), unitCost: n6(deltaUnit), totalCost: n4(c.deltaTotal),
    refType: c.refType, refId: c.refId, entryId: c.entryId ?? null, movementDate: c.date, note: c.note ?? null, createdBy: c.createdBy ?? null,
  } as any);
  await recalcItemCache(orgId, lot.itemId);
  return { deltaUnit };
}

/**
 * The lots a customer return goes back into: the lots this item was SOLD to
 * this customer from (invoices and shipments), most recent first, less what
 * has already come back. At each lot's current cost (spec 2.6). Refuses a
 * return larger than what was sold to them through lots — goods that never
 * left as tracked stock cannot come back into it.
 */
export async function planCustomerReturn(orgId: string, item: ItemCostInfo, qty: number, customerId: string): Promise<{ lotId: string; qty: number; unitCost: number }[]> {
  const res: any = await db.execute(sql`
    with sold as (
      select m.lot_id, -sum(m.qty::numeric) as q, max(m.movement_date) as last
      from inventory_movements m
      where m.org_id = ${orgId} and m.item_id = ${item.id} and m.movement_type = 'issue_sale' and m.lot_id is not null
        and (exists (select 1 from journal_lines l where l.entry_id = m.entry_id and l.name_type = 'Customer' and l.name_id = ${customerId})
             or exists (select 1 from sales_shipments s where s.entry_id = m.entry_id and s.customer_id = ${customerId}))
      group by m.lot_id
    ), back as (
      select m.lot_id, sum(m.qty::numeric) as q
      from inventory_movements m
      where m.org_id = ${orgId} and m.item_id = ${item.id} and m.movement_type = 'return_sale'
        and exists (select 1 from journal_lines l where l.entry_id = m.entry_id and l.name_type = 'Customer' and l.name_id = ${customerId})
      group by m.lot_id
    )
    select s.lot_id, s.q - coalesce(b.q, 0) as open, l.unit_cost, s.last
    from sold s join inventory_lots l on l.id = s.lot_id left join back b on b.lot_id = s.lot_id
    where s.q - coalesce(b.q, 0) > 0
    order by s.last desc`);
  const rows: any[] = res?.rows ?? res ?? [];
  let left = roundQty(qty);
  const out: { lotId: string; qty: number; unitCost: number }[] = [];
  for (const r of rows) {
    if (left <= QTY_EPSILON) break;
    const take = Math.min(num(r.open), left);
    out.push({ lotId: String(r.lot_id), qty: roundQty(take), unitCost: num(r.unit_cost) });
    left = roundQty(left - take);
  }
  if (left > QTY_EPSILON) {
    const sold = roundQty(qty - left);
    throw new LedgerValidationError(`${item.name}: only ${sold}${item.baseUom ? " " + item.baseUom : ""} was sold to this customer from tracked stock (net of earlier returns), so ${roundQty(qty)} can't be returned into it. Untick "Goods returned" for a price credit.`);
  }
  return out;
}
