/**
 * Sourcing policy — where an item may be bought from.
 *
 * Two objects, deliberately kept apart, which is how every mature system models
 * this (SAP purchasing info record vs source list; Oracle supplier-item
 * attributes vs ASL status):
 *
 *   item_supplier_skus  — COMMERCIAL: what this vendor charges, in what unit,
 *                         in what packs, how long they take. Never restrictive
 *                         by itself.
 *   ap_items.sourcing_policy — AUTHORISATION: whether the link is required at
 *                         all. A property of the ITEM, because "anyone can
 *                         supply this" cannot be expressed by a link row: such
 *                         a row would have to carry the supplier_id it is
 *                         simultaneously claiming not to have.
 *
 * `open` and "no link yet" are different facts and the model keeps them
 * distinct. `open` says anyone may supply it. A missing link on a `restricted`
 * item says we have not decided yet — which is a gap to close, not a licence.
 */

import { kindOf, itemCanBePurchased } from "@/lib/inventory/item-kinds";

export type SourcingPolicy = "restricted" | "open";

export type SourcingMeta = {
  policy: SourcingPolicy;
  label: string;
  blurb: string;
  /** May this item be ordered from a supplier it is not linked to? */
  allowsAnySupplier: boolean;
  /** May a supplier link for this item carry pack configuration? */
  allowsPackConfiguration: boolean;
};

export const SOURCING_POLICIES: Record<SourcingPolicy, SourcingMeta> = {
  restricted: {
    policy: "restricted",
    label: "Linked suppliers only",
    blurb: "Bought from the suppliers linked below, in their units and packs.",
    allowsAnySupplier: false,
    allowsPackConfiguration: true,
  },
  open: {
    // Pack configuration is withheld rather than merely unused: a pack
    // describes how ONE named vendor boxes the item, and an open item has no
    // such vendor to name. It is ordered in its own base UoM at factor 1 —
    // which is exactly the fallback orderOptions() already seeds.
    policy: "open",
    label: "Any supplier",
    blurb: "Bought from anyone, in the item's own unit. No pack configuration.",
    allowsAnySupplier: true,
    allowsPackConfiguration: false,
  },
};

/** Normalise any stored/legacy value. Anything unrecognised is restrictive. */
export function sourcingOf(policy?: string | null): SourcingMeta {
  const p = (policy ?? "").trim();
  return p === "open" ? SOURCING_POLICIES.open : SOURCING_POLICIES.restricted;
}

/**
 * The policy a NEW item starts with when nobody chose one. Same rule 0089
 * applied to existing items: stock (tracked) kinds are restricted to their
 * linked suppliers; Service and Non-Inventory are open, because
 * pack-configuring "Consulting" is meaningless. Without this, every item
 * created after 0089 took the column default, `restricted`, so the first
 * Bill for a new Service item was refused.
 */
export const defaultSourcingPolicy = (productType?: string | null): SourcingPolicy =>
  kindOf(productType).tracked ? "restricted" : "open";

export const allowsAnySupplier = (policy?: string | null) => sourcingOf(policy).allowsAnySupplier;
export const allowsPackConfiguration = (policy?: string | null) => sourcingOf(policy).allowsPackConfiguration;

/**
 * Base units per one supplier UoM, applied to a stored price.
 *
 * A link's `unit_price` is quoted per ONE SUPPLIER UoM because that is how the
 * vendor's own price list reads, and a record you cannot check against the
 * price list is a record nobody maintains. A document line, though, charges per
 * ORDER unit — which changes with the pack level — so the two are reconciled
 * through the item's base unit:
 *
 *     price per base unit  = unit_price / base-units-per-supplier-unit
 *     rate for a pack      = price per base unit * units_per_order_unit
 *
 * Yarn at 480/kg with a 25kg bag and a 20-bag pallet therefore prices as
 * 480 per kg, 12,000 per bag, 240,000 per pallet — one stored number, every
 * level consistent, and no level rounded before it is multiplied.
 */
/** The packaging level a supplier price was quoted at (0092). */
export const PRICE_BASES = ["unit", "inner", "outer"] as const;
export type PriceBasis = typeof PRICE_BASES[number];
type PackShape = { innerUnitPackSize?: any; unitsInOuterPack?: any };

/**
 * How many SUPPLIER units one of this level holds: unit = 1, inner = the inner
 * pack size, outer = outer count × inner size. null when the link does not have
 * that level — a price cannot be quoted per carton on a link with no carton.
 */
export function supplierUnitsIn(basis: string | null | undefined, link: PackShape): number | null {
  const inner = Number(link.innerUnitPackSize) || 0;
  const outer = Number(link.unitsInOuterPack) || 0;
  if (!basis || basis === "unit") return 1;
  if (basis === "inner") return inner > 0 ? inner : null;
  if (basis === "outer") return inner > 0 && outer > 0 ? inner * outer : null;
  return null;
}

/**
 * Price per ONE supplier UoM from a price quoted at some level. A 30-litre
 * bottle at 300 is 10 per litre. This is what `unit_price` stores; the quote
 * itself is kept too, because the per-unit figure is lossy (see 0092).
 */
export function unitPriceFromQuote(quoted: any, basis: string | null | undefined, link: PackShape): number | null {
  const q = Number(quoted);
  const n = supplierUnitsIn(basis, link);
  if (!isFinite(q) || q <= 0 || !n) return null;
  return q / n;
}

/**
 * Price per BASE unit for a link — the one figure every order unit is priced
 * from. Taken from the quote at its own level when there is one, so ordering
 * in the level it was quoted at gives back the quote exactly (100 per 3-litre
 * bottle is 100 per bottle, not 99.999999), and from unit_price otherwise.
 */
export function basePriceOf(link: PackShape & { quotedPrice?: any; priceBasis?: string | null; unitPrice?: any }, baseUnitsPerSupplierUnit: number | null): number | null {
  if (!baseUnitsPerSupplierUnit || baseUnitsPerSupplierUnit <= 0) return null;
  const n = supplierUnitsIn(link.priceBasis, link);
  const q = Number(link.quotedPrice);
  if (isFinite(q) && q > 0 && n) return q / (n * baseUnitsPerSupplierUnit);
  return pricePerBaseUnit(link.unitPrice, baseUnitsPerSupplierUnit);
}

export function pricePerBaseUnit(unitPrice: any, baseUnitsPerSupplierUnit: number): number | null {
  const p = Number(unitPrice);
  if (!isFinite(p) || p <= 0) return null;
  if (!isFinite(baseUnitsPerSupplierUnit) || baseUnitsPerSupplierUnit <= 0) return null;
  return p / baseUnitsPerSupplierUnit;
}

// ── Enforcement ──────────────────────────────────────────────────────────────

/**
 * Which purchase documents the policy binds.
 *
 * It binds every document that ACQUIRES goods, not only the Purchase Order.
 * CLAUDE.md is explicit that each procure-to-pay step is bypassable — a Bill
 * with tracked items posts Dr Inventory and creates lots with no PO anywhere —
 * so a rule that only covered POs would be advisory: the first person in a
 * hurry posts a Bill instead and the discipline is gone.
 *
 * VendorCredit is deliberately absent. It is a RETURN, not a purchase: it
 * reduces what is owed for goods already received, and blocking it would strand
 * a legitimate return when a supplier link is later tidied away. Job work is
 * absent for a different reason — material sent to a knitter was never bought
 * from them, so there is nothing to authorise.
 *
 * `PurchaseOrder` here means the trade-document PO (`lib/accounting/
 * trade-documents.ts`), not Payables' own `purchase_orders`/
 * `purchase_order_lines` table. That table is outside this check's scope
 * entirely — its `item_id` is the provider's (QBO/Xero) id, not `ap_items.id`,
 * and its only outlet (`lib/po-push.ts`) pushes to QuickBooks/Xero without
 * ever posting locally or creating a lot. See CLAUDE.md's "Supplier
 * sourcing" section for the full reasoning and the tests that pin it.
 */
export const SOURCING_ENFORCED_TYPES = new Set(["PurchaseOrder", "Bill", "Expense"]);

export type SourcingLine = { itemId?: string | null; description?: string | null };
export type SourcingItem = { id: string; name?: string | null; sourcingPolicy?: string | null; productType?: string | null; canBePurchased?: boolean | null };

export type SourcingViolation = { itemId: string; itemName: string; message: string };

/**
 * Which lines of a purchase document name an item this supplier may not supply.
 *
 * Pure, and separate from the query that feeds it, so the rule can be proven
 * without a database — `linkedItemIds` is simply "the items this supplier is
 * linked to". Same split as lib/modules.ts / lib/modules-server.ts.
 *
 * Absence of a link on a `restricted` item is a real finding, but note what it
 * is NOT: evidence of wrongdoing. It means the sourcing decision has not been
 * recorded, which is why the message says how to record it rather than simply
 * refusing.
 */
export function sourcingViolations(
  lines: SourcingLine[],
  items: Map<string, SourcingItem>,
  linkedItemIds: Set<string>,
  supplierName?: string | null,
): SourcingViolation[] {
  const who = supplierName?.trim() || "this supplier";
  const out: SourcingViolation[] = [];
  const seen = new Set<string>();
  for (const l of lines ?? []) {
    const itemId = l?.itemId;
    if (!itemId || seen.has(itemId)) continue;
    const item = items.get(itemId);
    // An item we cannot see is not one we can judge; the document's own
    // validation deals with a bad id.
    if (!item) continue;
    const itemName = item.name?.trim() || "This item";

    // A kind that cannot be bought at all fails first, and says so. Work in
    // Progress is tracked but neither bought nor sold — it has no Suppliers
    // panel and never will — so the ordinary "link it to this supplier"
    // message would send the buyer looking for a control that does not exist.
    const kind = kindOf(item.productType);
    if (!itemCanBePurchased(item)) {
      seen.add(itemId);
      out.push({
        itemId, itemName,
        message: item.canBePurchased === false
          ? `${itemName} is set as not purchasable. Turn on "Can be purchased" on the item if you do buy it.`
          : `${itemName} is a ${kind.label} — it cannot be purchased. ${kind.producible ? "It is created by a production build, not bought." : "Change its type if you do buy it."}`,
      });
      continue;
    }

    if (allowsAnySupplier(item.sourcingPolicy)) continue;
    if (linkedItemIds.has(itemId)) continue;
    seen.add(itemId);
    out.push({
      itemId,
      itemName,
      message: `${itemName} is not linked to ${who}. Link it on the item's Suppliers panel — with their unit, packaging and price — or set the item to "${SOURCING_POLICIES.open.label}" if anyone may supply it.`,
    });
  }
  return out;
}

/**
 * Purchasable items that only lack a link to this supplier: what a purchase form offers under "Not linked yet".
 * An item that cannot be bought at all is not one of them, because linking it would not help.
 */
export function unlinkedItems<T extends SourcingItem>(items: T[], linkedItemIds: Set<string>): T[] {
  return items.filter(it => itemCanBePurchased(it) && !allowsAnySupplier(it.sourcingPolicy) && !linkedItemIds.has(it.id));
}
