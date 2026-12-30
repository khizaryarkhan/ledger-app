/**
 * GET    /api/inventory/items/[id]  → item + its SKUs / supplier SKUs
 * PATCH  /api/inventory/items/[id]  → update item fields
 * DELETE /api/inventory/items/[id]  → delete the item (SKUs cascade)
 */

import { adminOr } from "@/lib/dyeing/job-duties";
import { roundQty } from "@/lib/inventory/round";
import { db } from "@/db";
import { identifiersForItem } from "@/lib/inventory/identifiers-server";
import { supplierPartNumbersForItem } from "@/lib/inventory/part-numbers-server";
import { partNumbersByLevel } from "@/lib/inventory/part-numbers";
import { itemNameTaken, duplicateNameMessage } from "@/lib/inventory/item-name";
import { apItems, itemSkus, itemSupplierSkus, apSuppliers, inventoryLots, inventoryMovements } from "@/db/schema";
import { requireOrg, ok, bad } from "@/lib/api";
import { and, eq, asc, desc, inArray, isNotNull, sql } from "drizzle-orm";
import { kindOf, qboItemType, itemCanBeSold, itemCanBePurchased } from "@/lib/inventory/item-kinds";
import { sourcingOf } from "@/lib/inventory/sourcing";
import { prepareItemAccounting, effectiveInventoryAccount } from "@/lib/accounting/account-roles-server";
import { onHandBySku } from "@/lib/inventory/valuation";
import { itemReferences, itemHasStockHistory, blockerMessage } from "@/lib/inventory/references";
import { NextResponse } from "next/server";
import { uom, uomError } from "@/lib/inventory/uom";

const s = (v: any, n = 255) => (v == null || String(v).trim() === "" ? null : String(v).trim().slice(0, n));
const numOrNull = (v: any) => (v == null || v === "" || isNaN(Number(v)) ? null : Number(v));

export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const { error, orgId } = await requireOrg();
  if (error) return error;
  const [item] = await db.select().from(apItems).where(and(eq(apItems.id, params.id), eq(apItems.orgId, orgId!))).limit(1);
  if (!item) return bad("Item not found", 404);
  const skus = await db.select().from(itemSkus).where(eq(itemSkus.itemId, params.id)).orderBy(asc(itemSkus.createdAt));
  const supRows = await db.select().from(itemSupplierSkus).where(eq(itemSupplierSkus.itemId, params.id)).orderBy(asc(itemSupplierSkus.createdAt));
  const supIds = [...new Set(supRows.map(r => r.supplierId).filter(Boolean) as string[])];
  const sups = supIds.length ? await db.select({ id: apSuppliers.id, name: apSuppliers.displayName, name2: apSuppliers.name }).from(apSuppliers).where(and(eq(apSuppliers.orgId, orgId!), inArray(apSuppliers.id, supIds))) : [];
  const supName = new Map(sups.map(x => [x.id, x.name || x.name2]));
  // Open FIFO cost lots + recent stock movements for inventory-tracked items.
  const lots = await db.select().from(inventoryLots)
    .where(and(eq(inventoryLots.orgId, orgId!), eq(inventoryLots.itemId, params.id), eq(inventoryLots.status, "Open"), sql`${inventoryLots.ownerPartyId} is null`))
    .orderBy(asc(inventoryLots.receivedDate), asc(inventoryLots.createdAt));
  const movements = await db.select().from(inventoryMovements)
    .where(and(eq(inventoryMovements.orgId, orgId!), eq(inventoryMovements.itemId, params.id)))
    .orderBy(desc(inventoryMovements.createdAt)).limit(50);
  // Per-SKU on-hand (base qty & value) → packs via each SKU's inner pack size.
  const bySku = await onHandBySku(orgId!, params.id);
  const skuSize = new Map(skus.map(s => [s.id, Number(s.innerUnitPackSize) || 0]));
  const onHandBySkuOut = [...bySku.entries()].map(([skuId, v]) => {
    const size = skuId ? (skuSize.get(skuId) || 0) : 0;
    return { skuId, baseQty: v.qty, value: Math.round(v.value * 100) / 100, packs: size > 0 ? roundQty(v.qty / size) : null };
  });
  // Barcodes per level, attached to their owner so each drawer can edit its own.
  const ids = await identifiersForItem(orgId!, params.id);
  const codesFor = (pick: (x: typeof ids[number]) => boolean) =>
    Object.fromEntries(ids.filter(pick).map(x => [x.packLevel, { scheme: x.scheme, code: x.code }]));
  // Supplier part numbers per level (0140), attached to their link.
  const parts = await supplierPartNumbersForItem(orgId!, params.id);
  return ok({
    item,
    skus: skus.map(r => ({ ...r, identifiers: codesFor(x => x.itemSkuId === r.id) })),
    supplierSkus: supRows.map(r => ({ ...r, supplierName: r.supplierId ? supName.get(r.supplierId) ?? null : null, identifiers: codesFor(x => x.supplierSkuId === r.id), partNumbers: partNumbersByLevel(parts.filter(p => p.supplierSkuId === r.id)) })),
    lots,
    movements,
    onHandBySku: onHandBySkuOut,
  });
}

export async function PATCH(req: Request, { params }: { params: { id: string } }) {
  const { error, orgId, role, job } = await requireOrg();
  if (error) return error;
  if (!adminOr(role, job, "buy")) return bad("Admins only", 403);
  const b = await req.json().catch(() => ({}));
  const [existing] = await db.select().from(apItems).where(and(eq(apItems.id, params.id), eq(apItems.orgId, orgId!))).limit(1);
  if (!existing) return bad("Item not found", 404);
  // Base UoM & kind are the costing basis — lock them once the item has stock
  // history, or the whole valuation would be inconsistent.
  // The edit drawer resends every field, so the base unit is only checked when it
  // actually CHANGES: an item whose stored unit predates this rule stays editable.
  const sentBase = b.baseUom === undefined ? undefined : (uom(b.baseUom)?.code ?? s(b.baseUom, 16));
  const changingBase = sentBase !== undefined && sentBase !== existing.baseUom;
  if (changingBase) { const e = uomError(sentBase, "Base unit"); if (e) return bad(e); }
  const changingKind = b.productType !== undefined && kindOf(b.productType).kind !== existing.productType;
  if (changingBase || changingKind) {
    if (await itemHasStockHistory(orgId!, params.id)) return bad("This item already has stock movements — its base UoM and type are locked. Create a new item instead.", 409);
  }
  const set: Record<string, any> = { updatedAt: new Date() };
  if (b.name !== undefined) {
    set.name = s(b.name);
    if (!set.name) return bad("Item name is required");
    // Only when the name CHANGES: the edit drawer always sends it, and an item
    // that already shares a name (from before this rule, or from a QBO sync)
    // must stay editable rather than be locked out of every other change.
    const renamed = set.name.trim().toLowerCase() !== String(existing.name ?? "").trim().toLowerCase();
    if (renamed && await itemNameTaken(orgId!, set.name, params.id)) return bad(duplicateNameMessage(set.name), 409);
  }
  if (b.category !== undefined) set.category = s(b.category, 128);
  if (sentBase !== undefined) set.baseUom = sentBase;
  if (b.code !== undefined) set.code = s(b.code, 64);
  if (b.status !== undefined) set.status = s(b.status, 32);
  if (b.productType !== undefined) { const m = kindOf(b.productType); set.productType = m.kind; set.itemType = qboItemType(m.kind); }
  if (b.minOhQty !== undefined) set.minOhQty = (numOrNull(b.minOhQty) ?? 0).toString();
  if (b.unitPrice !== undefined) set.unitPrice = numOrNull(b.unitPrice);
  if (b.unitCost !== undefined) set.unitCost = numOrNull(b.unitCost);
  // expenseAccountId is set below, through prepareItemAccounting — it needs
  // the same income/expense requirement check an untracked item's incomeAccountId
  // already gets, not a raw unvalidated write.
  if (b.lotTracked !== undefined) set.lotTracked = !!b.lotTracked;
  if (b.taxRateId !== undefined) set.taxRateId = s(b.taxRateId, 64);
  if (b.purchaseTaxRateId !== undefined) set.purchaseTaxRateId = s(b.purchaseTaxRateId, 64);
  if (typeof b.canBeSold === "boolean") set.canBeSold = b.canBeSold;
  if (typeof b.canBePurchased === "boolean") set.canBePurchased = b.canBePurchased;
  // A customer's material stays one: it never becomes a raw material or any other item of ours, and is never switched on for buying
  // or selling.
  if (existing.customerMaterial && (b.customerMaterial === false || changingKind || b.canBeSold === true || b.canBePurchased === true)) {
    return bad("This is a customer's material. It cannot become a raw material or any other item of yours, or be bought or sold. Create a separate item instead.", 409);
  }
  // Its name, code and unit come from its picks, changed on the Customer Materials screen only.
  if (existing.customerMaterial) {
    const differs = (v: unknown, now: unknown) => v !== undefined && String(v ?? "").trim() !== String(now ?? "").trim();
    if (differs(b.name, existing.name) || differs(b.code, existing.code) || differs(b.category, existing.category) || changingBase) {
      return bad("A customer material is edited under Dyeing > Customer Materials.", 409);
    }
  }
  // Nor does one of our items turn into a customer's material: that is chosen when the item is created, under Customer Materials.
  if (b.customerMaterial === true && !existing.customerMaterial) {
    return bad("One of your own items cannot become a customer's material. Create the material under Customer Materials instead.", 409);
  }
  if (b.sourcingPolicy !== undefined) {
    const meta = sourcingOf(b.sourcingPolicy);
    // Switching to "any supplier" would strand pack configurations that can no
    // longer be reached — and silently deleting a vendor's packaging because a
    // dropdown changed is not a decision this endpoint gets to make.
    if (!meta.allowsPackConfiguration) {
      const packed = await db.select({ id: itemSupplierSkus.id }).from(itemSupplierSkus)
        .where(and(eq(itemSupplierSkus.orgId, orgId!), eq(itemSupplierSkus.itemId, params.id), isNotNull(itemSupplierSkus.innerUnitPackSize)));
      if (packed.length) return bad(`This item has ${packed.length} supplier link${packed.length === 1 ? "" : "s"} with pack configuration. Remove ${packed.length === 1 ? "it" : "them"} before switching to "${meta.label}".`, 409);
    }
    set.sourcingPolicy = meta.policy;
  }
  // Accounting: group + validated overrides, evaluated against the kind the
  // item will HAVE (a Service turned Raw Material lands in a raw-material
  // group). Blank = inherit; a stale group of the wrong type falls back to the
  // default group of the new type rather than refusing the edit. Also fires on
  // expenseAccountId/canBeSold/canBePurchased now — an untracked item's income/
  // expense requirement depends on those too, not just the account fields.
  const touchesAccounting = ["postingGroupId", "assetAccountId", "cogsAccountId", "incomeAccountId", "expenseAccountId", "productType", "canBeSold", "canBePurchased"].some(k => b[k] !== undefined);
  if (touchesAccounting) {
    const pick = (k: "postingGroupId" | "assetAccountId" | "cogsAccountId" | "incomeAccountId" | "expenseAccountId") => b[k] !== undefined ? s(b[k], 64) : (existing as any)[k] ?? null;
    const productType = set.productType ?? existing.productType;
    const canBeSold = typeof b.canBeSold === "boolean" ? b.canBeSold : itemCanBeSold({ productType, canBeSold: existing.canBeSold });
    const canBePurchased = typeof b.canBePurchased === "boolean" ? b.canBePurchased : itemCanBePurchased({ productType, canBePurchased: existing.canBePurchased });
    const acc = await prepareItemAccounting(orgId!, {
      name: existing.name, productType,
      postingGroupId: b.postingGroupId !== undefined ? s(b.postingGroupId, 64) : (changingKind ? null : existing.postingGroupId),
      assetAccountId: pick("assetAccountId"), cogsAccountId: pick("cogsAccountId"),
      incomeAccountId: pick("incomeAccountId"), expenseAccountId: pick("expenseAccountId"),
      canBeSold, canBePurchased,
    });
    if ("error" in acc) return bad(acc.error);
    // Moving an item's stock to a different inventory account while it holds
    // value would strand that value in the old account — the GL keeps it, the
    // lots no longer point at it, and the two never reconcile again.
    if (Number(existing.invValue ?? 0) !== 0) {
      const before = await effectiveInventoryAccount(orgId!, existing);
      const after = await effectiveInventoryAccount(orgId!, { ...existing, productType, ...acc.values });
      if (before && after && before !== after) {
        return bad("This item holds stock, so its inventory account can't change here — the value on hand would be left behind in the old account. Change the posting group's mapping instead (Accounting → Setup → Posting Groups), which moves the balance with a reclass entry.", 409);
      }
    }
    Object.assign(set, acc.values);
  }
  await db.update(apItems).set(set).where(and(eq(apItems.id, params.id), eq(apItems.orgId, orgId!)));
  return ok({ id: params.id, updated: true });
}

export async function DELETE(_req: Request, { params }: { params: { id: string } }) {
  const { error, orgId, role } = await requireOrg();
  if (error) return error;
  if (!["company_admin", "super_admin"].includes(role!)) return bad("Admins only", 403);
  const blockers = await itemReferences(orgId!, params.id);
  if (blockers.length) return NextResponse.json({ error: blockerMessage("item", blockers), blockers }, { status: 409 });
  // Safe: no dependents. Its SKUs / supplier-SKUs cascade off (they're config).
  await db.delete(apItems).where(and(eq(apItems.id, params.id), eq(apItems.orgId, orgId!)));
  return ok({ id: params.id, deleted: true });
}
