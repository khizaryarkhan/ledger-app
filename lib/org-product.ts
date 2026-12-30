/**
 * What an organisation was sold (pure, client-safe): the standard product with modules ticked one by one, or the Dyeing Suite,
 * one package that brings every module a dye house needs. The product is never stored on its own: it is the Dyehouse edition switch
 * plus the Dyeing module, so the two can never disagree. Set by a platform admin only (PATCH /api/admin/organisations/[id]/modules).
 */
import { isDyehouseEdition } from "@/lib/dyehouse-edition";
import { MODULES, MODULE_KEYS, type ModuleKey } from "@/lib/modules";

export const ORG_PRODUCTS = ["standard", "dyeing"] as const;
export type OrgProduct = (typeof ORG_PRODUCTS)[number];

export const PRODUCT_LABEL: Record<OrgProduct, string> = { standard: "Standard", dyeing: "Dyeing Suite" };

/** Modules the suite cannot work without. Receivables brings Invoices and the Collections Board, Payables brings Bills. */
export const SUITE_MODULES: readonly ModuleKey[] = ["customer_stock", "manufacturing", "accounting", "receivables", "payables"];
/** Works on QuickBooks and Xero data; a suite customer keeps their books here. */
export const NOT_IN_SUITE: readonly ModuleKey[] = ["studio"];

const known = (modules: unknown): ModuleKey[] =>
  Array.isArray(modules) ? MODULE_KEYS.filter((k) => modules.includes(k)) : [];
const names = (keys: readonly ModuleKey[]) => keys.map((k) => MODULES[k].label).join(", ");

export function isOrgProduct(v: unknown): v is OrgProduct {
  return typeof v === "string" && (ORG_PRODUCTS as readonly string[]).includes(v);
}

export function productOf(edition: boolean | null | undefined, modules: unknown): OrgProduct {
  return isDyehouseEdition(edition, known(modules)) ? "dyeing" : "standard";
}

/** What to save when a product is chosen. Extras already sold (Resources, EDI, PAX) are kept; going back to Standard keeps every module. */
export function productSettings(product: OrgProduct, modules: unknown): { enabledModules: ModuleKey[]; dyehouseEdition: boolean } {
  const current = known(modules);
  if (product === "standard") return { enabledModules: current, dyehouseEdition: false };
  return {
    enabledModules: MODULE_KEYS.filter((k) => SUITE_MODULES.includes(k) || (current.includes(k) && !NOT_IN_SUITE.includes(k))),
    dyehouseEdition: true,
  };
}

/** Suite modules an organisation on the suite does not have (it was set up by hand, before the suite existed). */
export function missingFromSuite(modules: unknown): ModuleKey[] {
  const current = known(modules);
  return SUITE_MODULES.filter((k) => !current.includes(k));
}

/** Is this module's tick box fixed by the suite? One that is on but not in the suite may still be switched off. */
export function lockedBySuite(product: OrgProduct, key: ModuleKey, enabled: boolean): boolean {
  if (product !== "dyeing") return false;
  return enabled ? SUITE_MODULES.includes(key) : NOT_IN_SUITE.includes(key);
}

/**
 * Why a change to the module list is refused, or null. It judges only what the change does, so an organisation that is already
 * incomplete can still be edited.
 */
export function moduleChangeProblem(product: OrgProduct, before: unknown, after: unknown): string | null {
  if (product !== "dyeing") return null;
  const was = known(before), now = known(after);
  const removed = SUITE_MODULES.filter((k) => was.includes(k) && !now.includes(k));
  if (removed.length) return `The Dyeing Suite needs ${names(removed)}. Change the product to Standard first.`;
  const added = NOT_IN_SUITE.filter((k) => !was.includes(k) && now.includes(k));
  if (added.length) return `${names(added)} is not part of the Dyeing Suite. Change the product to Standard first.`;
  return null;
}

/** The plan name to offer for a product. A name somebody typed is never replaced. */
export function suggestPlanName(current: string, product: OrgProduct, standardName = ""): string {
  const automatic = ["", standardName, PRODUCT_LABEL.dyeing].includes(current.trim());
  if (!automatic) return current;
  return product === "dyeing" ? PRODUCT_LABEL.dyeing : standardName;
}
