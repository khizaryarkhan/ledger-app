/**
 * Dyehouse edition (pure, client-safe): an organisation that bought the Co-Manufacturer module can be shown as its own product.
 * It only HIDES: the other module tabs, the long Create menu and the receivables dashboard. Modules, permissions and URLs are unchanged,
 * so this is never a security control.
 */

/** The workspaces whose tabs stay. Accounting stays for the bank, the ledger and the financial reports. */
export const EDITION_WORKSPACES: readonly string[] = ["processing", "accounting"];

/** On only when a platform admin switched it on AND the organisation (and this person's role) can open Co-Manufacturer. */
export function isDyehouseEdition(flag: boolean | null | undefined, modules: readonly string[] | null | undefined): boolean {
  return !!flag && !!modules?.includes("customer_stock");
}

/** Where people land: someone with a job, on their own work; else the exceptions page, or goods-in without Manufacturing. */
export function editionHome(modules: readonly string[] | null | undefined, workRole?: string | null): string {
  if (workRole && modules?.includes("manufacturing")) return "/supply-chain/my-work";
  return modules?.includes("manufacturing") ? "/supply-chain/dyehouse" : "/supply-chain/customer-stock";
}

export interface CreateGroup { title: string; items: { label: string; href: string }[] }

/** The Create menu of the edition: only what a dye house raises, each form only when its module is on. */
export function editionCreateGroups(modules: readonly string[] | null | undefined): CreateGroup[] {
  const on = (k: string) => !!modules?.includes(k);
  const when = (yes: boolean, label: string, href: string) => (yes ? [{ label, href }] : []);
  const books = on("accounting");
  return [
    { title: "Sales", items: [
      ...when(books, "Invoice", "/accounting/new/Invoice"),
      ...when(books, "Receive payment", "/accounting/new/Payment"),
      ...when(books, "Credit note", "/accounting/new/CreditNote"),
      { label: "Add customer", href: "/customers?new=1" },
    ] },
    { title: "Purchases", items: [
      ...when(on("manufacturing"), "Purchase order", "/accounting/new/PurchaseOrder"),
      ...when(on("manufacturing"), "Goods Receipt", "/supply-chain/receiving?new=1"),
      ...when(books, "Bill", "/accounting/new/Bill"),
      ...when(books, "Pay bill", "/accounting/new/BillPayment"),
      ...when(books, "Expense", "/accounting/new/Expense"),
      { label: "Add supplier", href: "/payables/suppliers?new=1" },
    ] },
    { title: "Ledger", items: [
      ...when(books, "Bank deposit", "/accounting/new/Deposit"),
      ...when(books, "Transfer", "/accounting/new/Transfer"),
    ] },
  ].filter((g) => g.items.length > 0);
}
