/**
 * Per-org module assignment — which product areas an organisation has
 * access to. Manufacturing (BOM, production, job work, receiving, shipping,
 * lot traceability) is the first non-core module: assigned by a platform
 * admin, not self-service, since it's a vertical the org has bought into
 * rather than a preference they toggle. See CLAUDE.md "Modules & per-org
 * feature gating" for the full pattern.
 *
 * Client-safe (no `db`/server imports) — used by nav, the reports hub, and
 * the admin modules card. Server-side enforcement (`requireModule`) lives in
 * lib/modules-server.ts so it never gets pulled into a client bundle.
 */

export const MODULE_KEYS = ["receivables", "payables", "studio", "accounting", "manufacturing", "resources", "pax_console", "edi", "customer_stock"] as const;
export type ModuleKey = (typeof MODULE_KEYS)[number];

export const MODULES: Record<ModuleKey, { label: string; core: boolean; description: string }> = {
  receivables:   { label: "Receivables",           core: true,  description: "Collections board, invoices, customer escalations" },
  payables:      { label: "Payables",               core: true,  description: "Bills, purchase orders, supplier payments" },
  studio:        { label: "Data Studio",            core: true,  description: "Bulk QBO/Xero import, export, update, delete" },
  accounting:    { label: "Native Accounting",       core: true,  description: "General ledger, journal, native financial statements" },
  manufacturing: { label: "Manufacturing & Production", core: false, description: "Bill of materials, production builds, job work, receiving, shipping, lot traceability" },
  resources:     { label: "Resource Management",    core: false, description: "Schedule people and equipment against projects and production orders" },
  pax_console:   { label: "PAX Intelligence",       core: false, description: "Chat with your books using your own AI model, within your own permissions" },
  edi:           { label: "EDI",                    core: false, description: "Exchange purchase orders and other trade documents with trading partners as X12 files" },
  customer_stock: { label: "Dyeing",  core: false, description: "Dye work on fabric your customers own: the Dyeing workspace, with customer materials and stock tracked by lot, never on your books" },
};

/** What a new organisation starts with; the same list as the column default in db/schema.ts. */
export const DEFAULT_MODULES: readonly ModuleKey[] = ["receivables", "payables", "studio", "accounting"];

export function isModuleKey(v: unknown): v is ModuleKey {
  return typeof v === "string" && (MODULE_KEYS as readonly string[]).includes(v);
}

export function hasModule(enabledModules: unknown, key: ModuleKey): boolean {
  return Array.isArray(enabledModules) && enabledModules.includes(key);
}

// ── Who owns a URL ──────────────────────────────────────────────────────────
//
// The admin portal's module checkboxes used to be honoured for manufacturing
// and resources only; the four "core" modules were drawn unconditionally, so
// unticking Accounting or Studio for an org changed nothing anywhere. These
// two tables are the single answer to "which module does this page / API
// route belong to?" — the sidebar, the page guard (components/module-gate.tsx)
// and the server (requireOrg in lib/api.ts) all read them, so the three can
// never disagree.
//
// A URL is gated only when ONE module owns it outright. Much of the app is
// deliberately shared — Customers, Suppliers, Projects, Products, tax rates,
// currencies, the document detail page, PO/SO screens and the reports hub are
// reached from several modules (see CLAUDE.md "shared master data") — and
// gating those by URL prefix would break the module that borrows them. So an
// entry with `owner: null` is an explicit "shared, never gated", and it must
// sit ABOVE the prefix it carves out of: first match wins.
//
// manufacturing (/supply-chain pages, /api/production and /api/inventory
// except the shared items/skus/supplier-skus master data) and resources
// (/resources pages, /api/resources) ARE fully listed below, same as every
// other module — every one of their routes already called requireModule()
// independently before they were registered here, so registering them changed
// no runtime behaviour, only closed a registry gap (a bookmarked/typed URL to
// e.g. /supply-chain used to render with no gate at all).
// tests/module-gating.test.ts's reverse-completeness check guards against this
// class of gap recurring: every real page/API route must be either registered
// here (owned or explicit `owner: null`) or named in that test's own allowlist
// with a reason.

export type PathRule = { path: string; owner: ModuleKey | null; exact?: boolean };

export function matches(pathname: string, r: PathRule): boolean {
  if (pathname === r.path) return true;
  return !r.exact && pathname.startsWith(r.path + "/");
}

/** The first rule (in order) whose path matches pathname, or null if none does. */
export function findRule(rules: readonly PathRule[], pathname: string): PathRule | null {
  for (const r of rules) if (matches(pathname, r)) return r;
  return null;
}

function ownerOf(rules: readonly PathRule[], pathname: string): ModuleKey | null {
  return findRule(rules, pathname)?.owner ?? null;
}

const ACCOUNTING_REPORTS = [
  "trial-balance", "profit-loss", "comprehensive-income", "balance-sheet", "changes-in-equity", "general-ledger", "journal", "cash-flow",
  "tax-liability", "fx-exposure", "aged-receivables", "aged-payables", "credits-adjustments", "budget-vs-actual",
];

export const PAGE_OWNERS: readonly PathRule[] = [
  // Shared — carved out of the prefixes below.
  { path: "/payables/suppliers", owner: null },          // shared master data
  { path: "/batch/history", owner: null },               // Receivables' "Email History" runs on the batch engine
  { path: "/accounting/new/PurchaseOrder", owner: null }, // Supply Chain's documents, hosted under /accounting
  { path: "/accounting/new/SalesOrder", owner: null },

  // Studio
  { path: "/batch", owner: "studio" },

  // Payables
  { path: "/payables", owner: "payables" },

  // Accounting — the general ledger and what is built from it. Setup lists,
  // products, PO/SO, job work, the document detail page and the reports hub
  // stay shared: Supply Chain and Payables link to them.
  { path: "/accounting", owner: "accounting", exact: true },
  { path: "/accounting/dashboard", owner: "accounting" },
  { path: "/accounting/accounts", owner: "accounting" },
  { path: "/accounting/opening-balances", owner: "accounting" },
  { path: "/accounting/reconcile", owner: "accounting" },
  { path: "/accounting/new", owner: "accounting" },       // native GL documents (PO/SO carved out above)
  { path: "/accounting/trade/estimates", owner: "accounting" }, // estimates commit nothing — Accounting's (CLAUDE.md IA rule)
  { path: "/accounting/tax-codes", owner: "accounting" },       // native tax engine admin (sales-document refactor, Phase 3c)
  { path: "/accounting/recurring", owner: "accounting" },       // recurring document templates (QBO form-parity, Phase 6)
  { path: "/accounting/budgets", owner: "accounting" },         // budgets + budget vs actual
  { path: "/accounting/fixed-assets", owner: "accounting" },    // fixed-asset register + depreciation
  ...ACCOUNTING_REPORTS.map((r) => ({ path: `/accounting/reports/${r}`, owner: "accounting" as const })),

  // Receivables
  { path: "/dashboard", owner: "receivables" },
  { path: "/board", owner: "receivables" },
  { path: "/invoices", owner: "receivables" },
  { path: "/inbox", owner: "receivables" },
  { path: "/conversations", owner: "receivables" },
  { path: "/email-history", owner: "receivables" },
  { path: "/tasks", owner: "receivables" },
  { path: "/automations", owner: "receivables" },
  { path: "/performance", owner: "receivables" },
  { path: "/smart-views", owner: "receivables" },
  { path: "/ar-report", owner: "receivables" },
  { path: "/reports", owner: "receivables" },

  // Supply Chain / Resources — see CLAUDE.md "Modules & per-org feature gating".
  { path: "/supply-chain/edi", owner: "edi" },                // EDI partners & files: its own module, inside Supply Chain
  { path: "/supply-chain/customer-stock", owner: "customer_stock" },   // goods a customer owns; opt-in, inside Supply Chain
  { path: "/supply-chain/customer-deliveries", owner: "customer_stock" },   // handing those goods back after processing
  { path: "/supply-chain/loss-claims", owner: "customer_stock" },           // compensation for process loss above tolerance
  { path: "/supply-chain/on-time", owner: "customer_stock" },              // dye lots delivered against their Expected Completion Date
  { path: "/supply-chain/guide", owner: "customer_stock" },                // how to do each job in the dye house
  { path: "/supply-chain/approval-card", owner: "customer_stock" },        // where an approval card's QR code leads
  { path: "/supply-chain/setup", owner: "customer_stock" },                // getting a new dye house ready, step by step (admins)
  { path: "/supply-chain/users", owner: "customer_stock" },                // who works in the dye house, their job and their access (admins)
  { path: "/supply-chain/my-work", owner: "customer_stock" },              // one work list per job in the dye house
  { path: "/supply-chain/jobs", owner: "customer_stock" },                 // every job by stage, with its next step
  { path: "/supply-chain/customer-orders", owner: "customer_stock" },      // what customers want dyed, by colour, before the fabric arrives
  { path: "/supply-chain/colour-memory", owner: "customer_stock" },        // what was dyed before, to start a new colour from
  { path: "/supply-chain/colour-approvals", owner: "customer_stock" },     // shades customers have said yes to
  { path: "/supply-chain/samples", owner: "customer_stock" },              // pieces customers send to be tested and matched
  { path: "/supply-chain/dye-lots", owner: "customer_stock" },             // the job: received goods grouped for one shade and process
  { path: "/supply-chain/rework-returns", owner: "customer_stock" },        // goods sent back to be worked again
  { path: "/supply-chain/customer-statement", owner: "customer_stock" },    // what a customer's goods did while with us, and where they are in the work
  { path: "/supply-chain/margin", owner: "customer_stock" },                // margin on work done for customers' goods; meaningless without them
  { path: "/supply-chain/customer-materials", owner: "customer_stock" },    // the kinds of goods customers send; kept out of Products & Services
  { path: "/supply-chain/late", owner: "customer_stock" },                // jobs that will miss their date, and what would save them
  { path: "/supply-chain/dyehouse", owner: "customer_stock" },             // exceptions across customers' goods and machine batches
  { path: "/supply-chain", owner: "manufacturing" },
  { path: "/resources", owner: "resources" },
  { path: "/my-time", owner: "resources" },                    // employee self-service timesheet + reports
  { path: "/pax-console", owner: "pax_console" },
];

export const API_OWNERS: readonly PathRule[] = [
  // Shared — carved out of the prefixes below.
  { path: "/api/batch/jobs", owner: null },              // the job engine behind Receivables' bulk invoice send
  { path: "/api/payables/suppliers", owner: null },      // Accounting's purchases and GL reports read suppliers
  { path: "/api/inventory/items", owner: null },         // Products & Services — every org's master data, not just Supply Chain's
  { path: "/api/inventory/skus", owner: null },
  { path: "/api/inventory/supplier-skus", owner: null },
  { path: "/api/inventory/customer-part-numbers", owner: null }, // customer part numbers: item master data, like SKUs
  { path: "/api/data-points", owner: null },             // Settings -> Integrations: where Rep and Region are read from QuickBooks

  // Studio
  { path: "/api/batch", owner: "studio" },
  { path: "/api/google-sheets", owner: "studio" },       // scheduled imports

  // Payables
  { path: "/api/payables", owner: "payables" },

  // Accounting — GL-only reads and the manual journal. Document posting
  // (/api/documents, /api/transactions, /api/trade-documents), a single
  // entry (/api/ledger/journal/[id], read by the shared document page),
  // master-data lists (/api/accounting/[entity]) and period close stay
  // shared: Supply Chain posts through them too.
  { path: "/api/ledger/journal", owner: "accounting", exact: true },
  { path: "/api/ledger/trial-balance", owner: "accounting" },
  { path: "/api/financials", owner: "accounting" },
  { path: "/api/accounting/opening-balances", owner: "accounting" },
  { path: "/api/accounting/reconcile", owner: "accounting" },
  { path: "/api/accounting/aging", owner: "accounting" },
  { path: "/api/accounting/dashboard", owner: "accounting" },
  { path: "/api/accounting/cash-flow", owner: "accounting" },
  { path: "/api/accounting/fx-exposure", owner: "accounting" },
  { path: "/api/accounting/tax-liability", owner: "accounting" },
  { path: "/api/accounting/adjustments", owner: "accounting" },
  { path: "/api/accounting/journal-report", owner: "accounting" },
  // Native tax engine admin (sales-document refactor, Phase 3c) — Accounting-
  // only, unlike posting-groups (no Supply Chain overlap: tax codes aren't
  // an inventory-accounting concept).
  { path: "/api/accounting/tax-agencies", owner: "accounting" },
  { path: "/api/accounting/tax-components", owner: "accounting" },
  { path: "/api/accounting/tax-codes", owner: "accounting" },
  { path: "/api/accounting/bill-suggestions", owner: "accounting" },
  { path: "/api/accounting/budgets", owner: "accounting" },
  { path: "/api/accounting/report-views", owner: "accounting" },
  { path: "/api/accounting/budget-vs-actual", owner: "accounting" },
  { path: "/api/accounting/fixed-assets", owner: "accounting" },
  // QBO form-parity, Phase 6 "Make Recurring" — scoped to native ledger
  // document types only (Invoice/Bill/Expense/SalesReceipt/CreditNote/
  // RefundReceipt/VendorCredit), so Accounting, not shared.
  { path: "/api/recurring-templates", owner: "accounting" },

  // Supply Chain / Resources — every route here already called
  // requireModule() independently before it was registered; see the header
  // comment above.
  { path: "/api/production/margin", owner: "customer_stock" },   // listed ABOVE /api/production: first match wins
  { path: "/api/production", owner: "manufacturing" },
  { path: "/api/inventory", owner: "manufacturing" },
  { path: "/api/resources", owner: "resources" },
  { path: "/api/pax-console", owner: "pax_console" },
  { path: "/api/edi", owner: "edi" },
  { path: "/api/customer-stock", owner: "customer_stock" },

  // Receivables — only what nothing else calls. /api/invoices, /api/customers,
  // /api/communications, /api/tasks and /api/reps are loaded by the app-wide
  // data provider on every page, whatever the module.
  { path: "/api/board", owner: "receivables" },
  { path: "/api/disputes", owner: "receivables" },
  { path: "/api/responses", owner: "receivables" },
  { path: "/api/email-history", owner: "receivables" },
  // Statement of Open Invoices — only called from the Collections Board and
  // AR bulk-send; the customer/portal statement routes it's reached from are
  // themselves app/api/customers/** and app/api/portal/**, already carved
  // out above as shared/unowned.
  { path: "/api/statements", owner: "receivables" },
];

/** Where each module starts — the landing page offered when a page is blocked. */
export const MODULE_HOME: Record<ModuleKey, string> = {
  receivables:   "/dashboard",
  payables:      "/payables/dashboard",
  accounting:    "/accounting/dashboard",
  manufacturing: "/supply-chain/dashboard",
  resources:     "/resources/my-dashboard",
  studio:        "/batch",
  pax_console:   "/pax-console",
  edi:           "/supply-chain/edi",
  customer_stock: "/supply-chain/customer-stock",
};

// Header middleware.ts stamps with the real request path on every
// authenticated request — overwriting anything the client sent — so
// requireOrg() can enforce API_OWNERS without each route naming its module.
// Lives here, not in modules-server.ts, because middleware runs on the Edge.
export const APP_PATH_HEADER = "x-app-path";
// Same rule for the HTTP method, so a custom role with "view" access can refuse
// writes in requireOrg(). Set by middleware alongside x-app-path, never trusted from the client.
export const APP_METHOD_HEADER = "x-app-method";

/** The module that owns a page, or null when the page is shared / unowned. */
export function moduleForPage(pathname: string): ModuleKey | null {
  return ownerOf(PAGE_OWNERS, pathname);
}

/** The module that owns an API route, or null when the route is shared / unowned. */
export function moduleForApi(pathname: string): ModuleKey | null {
  return ownerOf(API_OWNERS, pathname);
}
