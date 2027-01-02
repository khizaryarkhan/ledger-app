/**
 * GET  /api/inventory/items[?type=FinishedProduct|RawMaterial]  → item register
 * POST /api/inventory/items                                     → create an item
 */

import { db } from "@/db";
import { apItems, inventoryLots } from "@/db/schema";
import { requireOrg, ok, bad } from "@/lib/api";
import { and, eq, asc, isNotNull, sql } from "drizzle-orm";
import { kindOf, qboItemType, defaultTradeFlags } from "@/lib/inventory/item-kinds";
import { sourcingOf, defaultSourcingPolicy } from "@/lib/inventory/sourcing";
import { itemNameTaken, duplicateNameMessage } from "@/lib/inventory/item-name";
import { prepareItemAccounting } from "@/lib/accounting/account-roles-server";
import { uom, uomError } from "@/lib/inventory/uom";

const s = (v: any, n = 255) => (v == null || String(v).trim() === "" ? null : String(v).trim().slice(0, n));
const numOrNull = (v: any) => (v == null || v === "" || isNaN(Number(v)) ? null : Number(v));

export async function GET(req: Request) {
  const { error, orgId } = await requireOrg();
  if (error) return error;
  const sp = new URL(req.url).searchParams;
  const type = sp.get("type");
  // A customer's goods are never in the ordinary item list: every picker (documents, BOMs, formulas, receiving, products) reads this
  // route, so leaving them out here keeps them out of all of them. Only the Dyeing screens ask for them ("only").
  const cm = sp.get("customerMaterial");
  const scope = cm === "only" ? eq(apItems.customerMaterial, true) : cm === "include" ? undefined : eq(apItems.customerMaterial, false);
  const base = type ? and(eq(apItems.orgId, orgId!), eq(apItems.productType, type)) : eq(apItems.orgId, orgId!);
  const rows = await db.select().from(apItems).where(scope ? and(base, scope) : base).orderBy(asc(apItems.name));
  // A customer's goods are never in our own on-hand figures, so their register also needs what is held for customers: open owned lots.
  const held = new Map<string, number>();
  if (cm === "only") {
    const sums = await db.select({ itemId: inventoryLots.itemId, qty: sql<string>`coalesce(sum(${inventoryLots.remainingQty}), 0)` })
      .from(inventoryLots)
      .where(and(eq(inventoryLots.orgId, orgId!), eq(inventoryLots.status, "Open"), isNotNull(inventoryLots.ownerPartyId)))
      .groupBy(inventoryLots.itemId);
    for (const x of sums) held.set(x.itemId, Number(x.qty));
  }
  return ok(rows.map(r => ({
    customerMaterial: r.customerMaterial,
    ...(r.customerMaterial ? { materialSpec: r.materialSpec ?? null, aliases: r.materialAliases ?? [] } : {}),
    ...(cm === "only" ? { heldQty: held.get(r.id) ?? 0 } : {}),
    id: r.id, name: r.name, code: r.code, category: r.category, baseUom: r.baseUom,
    productType: r.productType, status: r.status, minOhQty: Number(r.minOhQty ?? 0), source: r.source,
    unitPrice: r.unitPrice, unitCost: r.unitCost, incomeAccountId: r.incomeAccountId, expenseAccountId: r.expenseAccountId, taxRateId: r.taxRateId,
    assetAccountId: r.assetAccountId, cogsAccountId: r.cogsAccountId, lotTracked: r.lotTracked, postingGroupId: r.postingGroupId,
    canBeSold: r.canBeSold, canBePurchased: r.canBePurchased, purchaseTaxRateId: r.purchaseTaxRateId,
    sourcingPolicy: r.sourcingPolicy,
    labStrength: r.labStrength == null ? null : Number(r.labStrength),
    weightPerUnitKg: r.weightPerUnitKg == null ? null : Number(r.weightPerUnitKg), allergens: r.allergens ?? [],
    onHandQty: Number(r.onHandQty ?? 0), invValue: Number(r.invValue ?? 0),
  })));
}

export async function POST(req: Request) {
  // Deliberately NOT admin-gated (PATCH/DELETE in [id]/route.ts still are —
  // editing or deactivating an EXISTING item's accounting stays an admin
  // action). Creating one is reachable from any transaction form's "+ Add
  // new item…" quick-add (new-document-form.tsx), and posting a document —
  // which already lets any org member choose accounts, tax codes and
  // amounts — carries the same trust level; gating creation here while
  // posting itself has no role check at all just 403'd a non-admin mid
  // invoice with no way to continue. prepareItemAccounting below still
  // fully validates the result regardless of who created it.
  const { error, orgId } = await requireOrg();
  if (error) return error;
  const b = await req.json().catch(() => ({}));
  // A customer material is created from picks, by its own path (POST /api/inventory/materials).
  if (b?.customerMaterial === true) return bad("Create a customer material under Dyeing > Fabrics & Trims.");
  const name = s(b?.name); if (!name) return bad("Item name is required");
  if (await itemNameTaken(orgId!, name)) return bad(duplicateNameMessage(name), 409);
  const meta = kindOf(b?.productType);
  const productType = meta.kind;

  // New items carry the spec's defaults explicitly (null is kept only for
  // items made before the switches existed). Computed BEFORE prepareItemAccounting
  // so an untracked item's income/expense requirement is checked against what
  // this item will actually be able to do, not a stale default.
  const flags = defaultTradeFlags(productType);
  const canBeSold = typeof b?.canBeSold === "boolean" ? b.canBeSold : flags.canBeSold;
  const canBePurchased = typeof b?.canBePurchased === "boolean" ? b.canBePurchased : flags.canBePurchased;

  // A tracked item's accounts come from its POSTING GROUP (blank = the default
  // group of its type); the three account fields are optional overrides, each
  // checked against the role it stands in for. Nothing is defaulted onto the
  // item itself any more — an inherited account that was copied onto every item
  // could never be remapped in one place. An untracked item (Service,
  // Non-Inventory, Other Charge) has no group — its own income/expense fields
  // are required and type-checked directly (sellable needs income, purchasable
  // needs expense).
  const acc = await prepareItemAccounting(orgId!, {
    name, productType, postingGroupId: s(b?.postingGroupId, 64),
    assetAccountId: s(b?.assetAccountId, 64), cogsAccountId: s(b?.cogsAccountId, 64),
    incomeAccountId: s(b?.incomeAccountId, 64), expenseAccountId: s(b?.expenseAccountId, 64),
    canBeSold, canBePurchased,
  });
  if ("error" in acc) return bad(acc.error);
  // The base unit must be one we know: stock is counted in it, and an EDI line
  // translates it into a unit code. Stored in canonical form ("KG" -> "kg").
  const baseErr = uomError(b?.baseUom, "Base unit");
  if (baseErr) return bad(baseErr);
  const lotTracked = b?.lotTracked === undefined ? meta.lotTrackedDefault : !!b.lotTracked;
  // Chosen in the New item drawer; otherwise the kind's default. Never left to
  // the column default, which is `restricted` for every kind.
  const sourcingPolicy = b?.sourcingPolicy ? sourcingOf(b.sourcingPolicy).policy : defaultSourcingPolicy(productType);

  const [row] = await db.insert(apItems).values({
    orgId: orgId!, source: "native", name,
    productType, baseUom: uom(b?.baseUom)?.code ?? null, category: s(b?.category, 128), code: s(b?.code, 64),
    minOhQty: (numOrNull(b?.minOhQty) ?? 0).toString(),
    itemType: qboItemType(productType),
    unitPrice: numOrNull(b?.unitPrice) as any, unitCost: numOrNull(b?.unitCost) as any,
    incomeAccountId: acc.values.incomeAccountId, expenseAccountId: acc.values.expenseAccountId, taxRateId: s(b?.taxRateId, 64),
    assetAccountId: acc.values.assetAccountId, cogsAccountId: acc.values.cogsAccountId, postingGroupId: acc.values.postingGroupId,
    lotTracked, sourcingPolicy, canBeSold, canBePurchased, purchaseTaxRateId: s(b?.purchaseTaxRateId, 64),
    status: "Active",
  } as any).returning();
  return ok(row);
}
