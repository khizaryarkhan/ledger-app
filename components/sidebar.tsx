"use client";

import React, { useState, useEffect, useLayoutEffect, useRef } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useSession, signOut } from "next-auth/react";
import {
  LayoutDashboard, Users, Briefcase, FileText, Kanban, Filter, Inbox,
  CheckSquare, BarChart3, Zap, LogOut, Shield, TrendingUp, X,
  MessageSquare, ShoppingCart, Receipt, Building2, CreditCard, FileCode2,
  ChevronDown, ArrowLeftRight, Bell, Workflow, Package, BookOpen,
  Layers, History, Clock, GitBranch, ListTree, Check, Database, ChevronRight, Contact,
  Scale, ClipboardList, PackageCheck, Truck, Landmark, Factory, ShieldCheck, Gauge, ScrollText,
  CalendarClock, Wrench, MapPin, Percent, Repeat, Sparkles
} from "lucide-react";
import { createPortal } from "react-dom";
import { resourceNavFor, SELF_ONLY_CAPS, type ResourceCaps } from "@/lib/resources/nav";
import { RESOURCE_NAV_ICONS } from "@/components/resource-nav-icons";
import { useData } from "./data-provider";
import { hasModule, type ModuleKey } from "@/lib/modules";

interface SidebarProps {
  isOpen?: boolean;
  onClose?: () => void;
  collapsed?: boolean;
}

interface NavItem {
  href: string;
  label: string;
  icon: React.ComponentType<{ size?: number | string; strokeWidth?: number | string; className?: string }>;
  count?: number;
  urgent?: boolean;
}

export function Sidebar({ isOpen = false, onClose, collapsed = false }: SidebarProps) {
  const pathname = usePathname();
  const router = useRouter();
  const { data: session } = useSession();
  const { invoices, communications, tasks, orgSettings } = useData();

  const role = (session?.user as any)?.role;
  const isAdmin = role === "super_admin" || role === "company_admin";

  // Determine active department from URL
  const isPayables    = pathname.startsWith("/payables");
  const isReporting   = pathname.startsWith("/reporting");
  const isBatch       = pathname.startsWith("/batch");
  const isSupplyChain = pathname.startsWith("/supply-chain");
  const isAccounting  = pathname.startsWith("/accounting");
  const isResources   = pathname.startsWith("/resources");
  const isPax         = pathname.startsWith("/pax-console");
  type Department = "ar" | "ap" | "reporting" | "batch" | "accounting" | "supplychain" | "resources" | "pax";
  // Cross-cutting pages (Settings, Help) belong to no module. Landing on one
  // must NOT snap the sidebar back to Receivable — keep the module the user was
  // in so "click Settings → go back" stays in context.
  const isChrome = pathname.startsWith("/settings") || pathname.startsWith("/guide");
  // Shared entities (Customer, Supplier, Project) live at one real URL each,
  // reachable from more than one module's sidebar (see CLAUDE.md — "shared
  // master data, not a third copy"). Landing on one must NOT force-switch the
  // sidebar to whichever module happens to own that URL (e.g. clicking
  // "Customers" from Accounting was snapping the whole sidebar to
  // Receivables — reported as a bug) — treat them like the chrome pages
  // above: preserve whatever module the user was already in.
  const isSharedEntity =
    pathname === "/customers" || pathname.startsWith("/customers/") ||
    pathname === "/payables/suppliers" || pathname.startsWith("/payables/suppliers/") ||
    pathname === "/projects" || pathname.startsWith("/projects/") ||
    // Job History is reachable from Studio AND from Receivables ("Email
    // History" — bulk invoice sends run on the same batch engine). Reaching it
    // from Receivables must not snap the whole sidebar to Studio.
    pathname === "/batch/history" ||
    // Supply Chain reaches SEVEN destinations that live under /accounting —
    // Purchase Orders, Sales Orders, the reports hub (Stock Status, Lots &
    // Movements) and Products & Services. Without this they hit `isAccounting`
    // below and threw the whole sidebar into Accounting: you clicked "Stock
    // Status" inside Supply Chain and your navigation vanished.
    //
    // This is the SAME bug already fixed for /customers, /projects and
    // /payables/suppliers — it was simply never applied to the Supply Chain
    // links. Treating them as shared preserves lastDept, so the page behaves
    // correctly from BOTH sides: reached from Supply Chain you stay in Supply
    // Chain, reached from Accounting you stay in Accounting.
    pathname.startsWith("/accounting/trade/purchase-orders") ||
    pathname.startsWith("/accounting/trade/sales-orders") ||
    pathname === "/accounting/reports" || pathname.startsWith("/accounting/reports/") ||
    pathname === "/accounting/products" ||
    // The Accounting sidebar now also links to Invoices (Receivables), Bills
    // (Payables) and Shipping / Goods Receipts (Supply Chain). Same rule: reach
    // them from any workspace and you stay in that workspace.
    pathname === "/invoices" || pathname.startsWith("/invoices/") ||
    pathname === "/payables/bills" || pathname.startsWith("/payables/bills/") ||
    pathname === "/supply-chain/shipping" || pathname.startsWith("/supply-chain/shipping/") ||
    pathname === "/supply-chain/receiving" || pathname.startsWith("/supply-chain/receiving/");
  // isChrome/isSharedEntity must be checked FIRST. Every one of the shared
  // paths above (the Supply Chain links included) starts with /accounting or
  // /batch, so isAccounting/isBatch were matching — and winning — before this
  // ternary ever reached the isSharedEntity branch below it: the carve-out was
  // computed but never actually consulted for any of them. That is the bug
  // this fixes ("click Products & Services from Supply Chain, land in
  // Accounting") — checking prefixes before the shared/chrome flags looks
  // reasonable until you notice every listed shared URL matches one of them.
  const pathDepartment: Department | null =
    (isChrome || isSharedEntity) ? null
    : isPax ? "pax"
    : isResources ? "resources"
    : isSupplyChain ? "supplychain" : isAccounting ? "accounting" : isBatch ? "batch" : isReporting ? "reporting"
    : isPayables ? "ap"
    : "ar";
  const [lastDept, setLastDept] = useState<Department>(() => {
    if (typeof window === "undefined") return "ar";
    return ((localStorage.getItem("pa:lastDept") as Department) || "ar");
  });
  useEffect(() => {
    if (pathDepartment) { setLastDept(pathDepartment); try { localStorage.setItem("pa:lastDept", pathDepartment); } catch {} }
  }, [pathDepartment]);
  // Every workspace is gated by the org's modules (lib/modules.ts), the core
  // four included — they used to be drawn unconditionally, so unticking one in
  // the admin portal changed nothing.
  const on = (k: ModuleKey) => hasModule(orgSettings?.enabledModules, k);
  const deptVisible: Record<Department, boolean> = {
    ar: on("receivables"), ap: on("payables"), accounting: on("accounting"), batch: on("studio"),
    supplychain: on("manufacturing"), resources: on("resources"), pax: on("pax_console"),
    // Reporting is gated by the separate reporting_enabled flag, which only
    // ever hid the switcher entry — left exactly as it was (see CLAUDE.md).
    reporting: true,
  };
  // A module the org doesn't have never supplies the nav — not from the URL
  // (the page itself shows ModuleGate's notice) and not from a remembered
  // lastDept. Fall back to the first workspace the org does have.
  const wanted: Department = pathDepartment ?? lastDept;
  const department: Department = deptVisible[wanted] ? wanted
    : (["ar", "ap", "supplychain", "accounting", "resources", "pax", "reporting", "batch"] as Department[]).find(d => deptVisible[d]) ?? wanted;

  // Resources capabilities for the menu (see resourcesSections below). Fetched
  // only inside the Resources workspace; a failure leaves the self-only menu.
  const [resourceCaps, setResourceCaps] = useState<Omit<ResourceCaps, "modules"> | null>(null);
  const [resourceUnread, setResourceUnread] = useState(0);
  useEffect(() => {
    if (department !== "resources" || resourceCaps) return;
    fetch("/api/resources/me").then((r) => (r.ok ? r.json() : null)).then((d) => {
      if (d) {
        setResourceCaps({ approve: !!d.canApprove, team: !!d.canTeamReports, admin: !!d.isOrgAdmin });
        setResourceUnread(Number(d.unreadNotifications) || 0);
      }
    }).catch(() => {});
  }, [department, resourceCaps]);

  const [wsOpen, setWsOpen] = useState(false);

  const [responsesCount, setResponsesCount] = useState(0);
  useEffect(() => {
    fetch("/api/responses")
      .then(r => r.ok ? r.json() : null)
      .then(d => { if (d?.counts) setResponsesCount(d.counts.needsAttention || 0); })
      .catch(() => {});
  }, [pathname]);

  const counts = {
    inbox: communications.filter(c => c.direction === "Inbound").length,
    invoices: invoices.filter(i => i.paymentStatus !== "Paid").length,
    tasks: tasks.filter(t => !t.completed).length,
    responses: responsesCount,
  };

  const arSections: { label?: string; items: NavItem[] }[] = [
    {
      items: [
        { href: "/dashboard", label: "Dashboard", icon: LayoutDashboard },
      ],
    },
    {
      label: "OPERATIONS",
      items: [
        { href: "/board", label: "Collections Board", icon: Kanban },
        { href: "/conversations", label: "Customer Inbox", icon: MessageSquare, count: counts.responses, urgent: true },
        { href: "/automations", label: "Automations", icon: Zap },
        { href: "/inbox", label: "Communication Notes", icon: Inbox, count: counts.inbox },
        // Bulk invoice sends run as background jobs on the shared batch engine,
        // so their record lives on the one Job History screen (?op=send). Linked
        // from here because that is the module the send is started from — the
        // same "one real URL, reachable from more than one module" pattern as
        // Customers/Suppliers/Projects below.
        { href: "/email-history", label: "Email History", icon: History },
        { href: "/tasks", label: "Tasks", icon: CheckSquare, count: counts.tasks },
      ],
    },
    {
      label: "SALES",
      items: [
        { href: "/invoices", label: "Invoices", icon: FileText, count: counts.invoices },
        { href: "/customers", label: "Customers", icon: Users },
        { href: "/projects", label: "Projects", icon: Briefcase },
      ],
    },
    {
      label: "INSIGHTS",
      items: [
        { href: "/smart-views", label: "Smart Views", icon: Filter },
        { href: "/performance", label: "Performance", icon: TrendingUp },
        { href: "/reports", label: "Receivables Reports", icon: BarChart3 },
      ],
    },
  ];

  const apSections: { label?: string; items: NavItem[] }[] = [
    {
      items: [
        { href: "/payables/dashboard", label: "Dashboard", icon: LayoutDashboard },
      ],
    },
    {
      label: "OPERATIONS",
      items: [
        { href: "/payables/workspace", label: "Workspace", icon: Kanban },
        { href: "/payables/approval-inbox", label: "Approval Inbox", icon: Bell },
        { href: "/payables/supplier-queries", label: "Supplier Queries", icon: MessageSquare },
        { href: "/payables/payment-runs", label: "Payment Runs", icon: CreditCard },
        { href: "/payables/tasks", label: "Tasks", icon: CheckSquare },
        { href: "/payables/workflow-rules", label: "Workflow Rules", icon: Workflow },
      ],
    },
    {
      label: "PAYABLES",
      items: [
        { href: "/payables/purchase-orders", label: "Purchase Orders", icon: ShoppingCart },
        { href: "/payables/bills", label: "Bills", icon: Receipt },
        { href: "/payables/expense-transactions", label: "Expense transactions", icon: ListTree },
        { href: "/payables/suppliers", label: "Suppliers", icon: Building2 },
      ],
    },
    {
      label: "INSIGHTS",
      items: [
        { href: "/payables/smart-views", label: "Smart Views", icon: Filter },
        { href: "/payables/performance", label: "Performance", icon: TrendingUp },
        { href: "/payables/reports", label: "Payables Reports", icon: BarChart3 },
      ],
    },
  ];

  const reportingSections: { label?: string; items: NavItem[] }[] = [
    {
      items: [
        { href: "/reporting", label: "Overview", icon: LayoutDashboard },
        { href: "/reporting/executive-overview", label: "Executive Overview", icon: Gauge },
      ],
    },
    {
      label: "FINANCIAL",
      items: [
        { href: "/reporting/profit-loss",    label: "Profit & Loss",    icon: TrendingUp },
        { href: "/reporting/balance-sheet",  label: "Balance Sheet",    icon: BookOpen },
        { href: "/reporting/cash-flow",      label: "Cash Flow",        icon: CreditCard },
        { href: "/reporting/trial-balance",  label: "Trial Balance",    icon: FileText },   // the provider's own — see the section label

      ],
    },
    {
      label: "AGEING",
      items: [
        { href: "/reporting/ar-aging", label: "AR Ageing",  icon: BarChart3 },
        { href: "/reporting/ap-aging", label: "AP Ageing",  icon: BarChart3 },
      ],
    },
    {
      label: "MANAGEMENT REPORTING",
      items: [
        { href: "/reporting/structure",    label: "P&L Structure",    icon: ListTree },
        { href: "/reporting/studio",       label: "Profit Centers",   icon: Layers },
        { href: "/reporting/by-dimension", label: "Management P&L",   icon: BarChart3 },
      ],
    },
  ];

  const manufacturingEnabled = on("manufacturing");
  const resourcesEnabled = on("resources");

  // Phase 1a module IA restructure (see CLAUDE.md "Module information
  // architecture" section): Accounting's old "Master Data" group mixed the
  // ledger itself (Journal, Opening Balances) with genuine setup/reference
  // lists (Tax Rates, Classes, ...) — split into LEDGER (core GL, always
  // expanded — this is core navigation, not reference data) and SETUP (the
  // actual reference/config lists, kept as the collapsible flyout "Master
  // Data" used to be, since it's the larger of the two). Chart of Accounts
  // moved from Ledger into Setup on 2026-10-21 at the client's request — see
  // docs/11-risks-debt-and-open-questions.md's "Smaller debt" table for the
  // superseded rationale (it used to be called out as core nav specifically
  // to keep it out of Setup).
  // Sales Orders, Purchase Orders, Shipping, Receiving and Bill of Materials
  // moved OUT entirely — they commit to or execute physical goods movement,
  // which is Supply Chain's job now, not Accounting's. Sales/Purchases here
  // keep only the documents that move money or are pre-commitment paperwork
  // (Estimates quote, they don't commit stock).
  const accountingSections: { label?: string; items: NavItem[]; collapsible?: boolean; icon?: any }[] = [
    {
      items: [
        { href: "/accounting/dashboard", label: "Dashboard", icon: LayoutDashboard },
      ],
    },
    // One workspace for the whole trade cycle (2026-10-29): the documents that
    // move goods sit beside the ones that move money, so a user follows
    // quote → order → shipment → invoice (and PO → receipt → bill) without
    // switching workspaces. Each link is shown only when the module that owns
    // its screen is on — otherwise it would land on ModuleGate's notice.
    {
      label: "Operations",
      items: [
        { href: "/accounting/journal",   label: "Journal", icon: FileText },
        { href: "/accounting/reconcile", label: "Reconcile", icon: Landmark },
        { href: "/accounting/approvals", label: "Approvals", icon: ShieldCheck },
        { href: "/accounting/budgets",   label: "Budgets", icon: Scale },
        { href: "/accounting/fixed-assets", label: "Fixed Assets", icon: Building2 },
      ],
    },
    {
      label: "Sales",
      items: [
        { href: "/customers",  label: "Customers", icon: Users },
        { href: "/projects",   label: "Projects", icon: Briefcase },
        { href: "/accounting/trade/estimates",    label: "Estimates", icon: FileText },
        ...(manufacturingEnabled ? [
          { href: "/accounting/trade/sales-orders", label: "Sales Orders", icon: ShoppingCart },
          { href: "/supply-chain/shipping",         label: "Shipping", icon: Truck },
        ] : []),
        ...(on("receivables") ? [{ href: "/invoices", label: "Invoices", icon: FileText }] : []),
      ],
    },
    {
      label: "Purchases",
      items: [
        { href: "/payables/suppliers", label: "Suppliers", icon: Building2 },
        ...(manufacturingEnabled ? [
          { href: "/accounting/trade/purchase-orders", label: "Purchase Orders", icon: ShoppingCart },
          { href: "/supply-chain/receiving",           label: "Goods Receipts", icon: PackageCheck },
        ] : []),
        ...(on("payables") ? [{ href: "/payables/bills", label: "Bills", icon: Receipt }] : []),
        ...(manufacturingEnabled ? [{ href: "/accounting/jobwork", label: "Job Work", icon: Factory }] : []),
      ],
    },
    // "Others", at the product owner's explicit request (2026-10-29) — this
    // reverses the earlier "no group named Other/More/Misc" rule for this one
    // sidebar. Trial Balance (our ledger) is no longer a top-level link; it is
    // one of the statements in Accounting Reports.
    {
      label: "Insights",
      items: [
        { href: "/accounting/reports",   label: "Accounting Reports", icon: BarChart3 },
      ],
    },
    {
      label: "Setup",
      collapsible: true,
      icon: Database,
      items: [
        { href: "/accounting/accounts",          label: "Chart of Accounts",   icon: BookOpen },
        { href: "/accounting/opening-balances",  label: "Opening Balances",    icon: Scale },
        { href: "/accounting/tax-rates",         label: "Tax Rates",           icon: Receipt },
        // Native tax engine (sales-document refactor, Phase 3c): agencies,
        // dated rates and the codes built from them — what Invoices/Estimates/
        // etc. post tax through. Hides itself (shows a notice) for a synced
        // (QuickBooks/Xero) org, same as Posting Groups below.
        { href: "/accounting/tax-codes",         label: "Tax Codes",           icon: Percent },
        // QBO form-parity, Phase 6 "Make Recurring" — templates are created
        // from an existing document's own screen; this just lists/manages them.
        { href: "/accounting/recurring",         label: "Recurring Templates", icon: Repeat },
        // The inventory Chart-of-Accounts mapping: which account each stock
        // posting goes to. Setup, not Ledger — it is configuration, like tax rates.
        { href: "/accounting/posting-groups",    label: "Posting Groups",      icon: Layers },
        { href: "/accounting/classes",           label: "Classes",             icon: Layers },
        { href: "/accounting/locations",         label: "Locations",           icon: Building2 },
        { href: "/accounting/cost-centres",      label: "Cost Centres",        icon: CreditCard },
        { href: "/accounting/custom-fields",     label: "Custom Fields",       icon: ListTree },
        { href: "/accounting/parties/employees", label: "Employees",           icon: Contact },
        { href: "/accounting/products",          label: "Products & Services", icon: Package },
      ],
    },
  ];

  const batchSections: { label?: string; items: NavItem[] }[] = [
    {
      items: [
        { href: "/batch", label: "Data Studio", icon: Layers },
        { href: "/batch/scheduled", label: "Scheduled Imports", icon: Clock },
        { href: "/batch/history", label: "Job History", icon: History },
      ],
    },
  ];


  // Phase 1a rename: Production → Supply Chain. This module used to hold only
  // Schedule/Quick Build while Receiving, Shipping, Purchase Orders, Sales
  // Orders and BOM all lived under Accounting — splitting the operational
  // half of the product across two modules on no real principle. The
  // governing rule now: Supply Chain owns everything that moves physical
  // goods or commits to moving them; Accounting owns everything that moves
  // money or records what already moved. Four named sections, no "Other" bin.
  //
  // Purchasing Reports / Fulfilment Reports both point at the shared reports
  // hub (/accounting/reports) — there's no dedicated single page per group,
  // only per-report pages inside that hub (open-pos, expected-bills, ... /
  // open-sos, awaiting-invoicing, ...). Linking the whole hub is honest about
  // what exists; splitting it into two real pages is out of scope for a
  // nav-only pass. "Production Orders" has no screen separate from the
  // Schedule board (components/mo-console.tsx already IS the manufacturing
  // orders board) — both items point at /supply-chain on purpose, not a bug.
  const supplyChainSections: { label?: string; items: NavItem[] }[] = [
    // Dashboard and Reports are workspace-wide, not owned by any one section —
    // lifted to the top so they read the same way as Receivables and Payables.
    // This also removes three duplicate entries: "Purchasing Reports" and
    // "Fulfilment Reports" were two labels on the ONE shared hub
    // (/accounting/reports), and "Production Schedule" / "Production Orders"
    // were two labels on the ONE board (mo-console.tsx). Two names for one
    // screen is not a shortcut, it is a reason to distrust the menu.
    {
      items: [
        { href: "/supply-chain/dashboard", label: "Dashboard", icon: LayoutDashboard },
      ],
    },
    {
      label: "Operations",
      items: [
        { href: "/supply-chain", label: "Production Orders", icon: ListTree },
        { href: "/supply-chain/bom", label: "Bill of Materials", icon: GitBranch },
        // Where work is done and what an hour of it costs — the rates BOM
        // operations and MOs cost labour and overhead from.
        { href: "/supply-chain/work-centres", label: "Work Centres", icon: Factory },
      ],
    },
    {
      label: "Purchasing",
      items: [
        { href: "/accounting/trade/purchase-orders", label: "Purchase Orders", icon: ShoppingCart },
        { href: "/supply-chain/receiving", label: "Goods Receipts", icon: PackageCheck },
        // EDI is its own module (lib/modules.ts): shown only to an org that has it.
        ...(on("edi") ? [{ href: "/supply-chain/edi", label: "EDI", icon: FileCode2 }] : []),
      ],
    },
    {
      label: "Fulfilment",
      items: [
        { href: "/accounting/trade/sales-orders", label: "Sales Orders", icon: ShoppingCart },
        { href: "/supply-chain/shipping", label: "Shipments", icon: Truck },
      ],
    },
    {
      label: "Inventory",
      items: [
        { href: "/accounting/reports/stock-status", label: "Stock Status", icon: ClipboardList },
        { href: "/accounting/reports/lot-traceability", label: "Lots & Movements", icon: History },
        // Both belong to Inventory rather than to a new "Setup" group: a
        // location is master data about where stock lives, exactly as Products
        // & Materials is master data about what it is, and a transfer moves
        // stock without leaving Inventory's remit. A separate Setup group here
        // would hold two entries and split one idea across two places.
        { href: "/supply-chain/reorder", label: "Reorder Suggestions", icon: ClipboardList },
        { href: "/supply-chain/transfers", label: "Stock Transfers", icon: ArrowLeftRight },
        { href: "/supply-chain/adjustments", label: "Stock Adjustments", icon: ClipboardList },
        // "Stock Locations", not "Locations": Accounting > Setup already has a
        // Locations entry (/accounting/locations) and it is the GL reporting
        // DIMENSION, not a physical place. Two menu items with one word meaning
        // two different things is how a nav stops making sense.
        { href: "/supply-chain/locations", label: "Stock Locations", icon: MapPin },
        // "Products & Services", matching Accounting — this is literally the
        // same screen, and it was appearing under two different names.
        { href: "/accounting/products", label: "Products & Services", icon: Package },
      ],
    },
    {
      label: "Insights",
      items: [
        { href: "/accounting/reports", label: "Supply Chain Reports", icon: BarChart3 },
      ],
    },
  ];

  // Phase 1 of the Resource Management module (see CLAUDE.md): capacity &
  // scheduling of people/equipment against Projects and Manufacturing/Job
  // Work orders. Phase 2 adds actuals: Timesheets (log/approve/post time)
  // and Utilization (capacity vs planned vs actual), alongside Board.
  // Setup (People, Equipment, Timesheet Types, Holiday Calendars, Payroll
  // Settings) stays collapsible, matching the accounting Setup pattern.
  const paxSections: { label?: string; items: NavItem[]; collapsible?: boolean; icon?: any }[] = [
    { items: [{ href: "/pax-console", label: "PAX Console", icon: Sparkles }] },
  ];
  // The Resources menu is DATA (lib/resources/nav.ts): each link names the
  // capability its page enforces — approves time, sees a team, org admin, a
  // module — never a job title, so it fits any organisation's own designations,
  // custom roles and project leads. Capabilities come from /api/resources/me,
  // the same rules the pages apply; until they load, only the viewer's own links.
  const resourcesSections: { label?: string; items: NavItem[]; collapsible?: boolean; icon?: any }[] =
    resourceNavFor({ ...(resourceCaps ?? SELF_ONLY_CAPS), modules: orgSettings?.enabledModules ?? [] }).map((sec) => ({
      label: sec.label,
      collapsible: sec.collapsible,
      icon: sec.collapsible ? Database : undefined,
      items: sec.items.map((i) => ({
        href: i.href, label: i.label, icon: RESOURCE_NAV_ICONS[i.icon],
        ...(i.href === "/resources/notifications" && resourceUnread > 0 ? { count: resourceUnread } : {}),
      })),
    }));

  const sections = department === "batch" ? batchSections
    : department === "supplychain" ? supplyChainSections
    : department === "accounting" ? accountingSections
    : department === "reporting" ? reportingSections
    : department === "pax" ? paxSections
    : department === "resources" ? resourcesSections
    : department === "ap" ? apSections
    : arSections;

  // Workspace switcher entries — literal Tailwind classes (never build at runtime).
  const reportingEnabled = !!orgSettings?.reportingEnabled;
  const WORKSPACES = [
    ...(on("receivables") ? [{ key: "ar", label: "Receivables", Icon: ArrowLeftRight, href: "/dashboard", active: "bg-primary-ink/10 text-primary-ink", dot: "bg-brand-orange" }] : []),
    ...(on("payables") ? [{ key: "ap", label: "Payables", Icon: Package, href: "/payables/dashboard", active: "bg-primary-ink/10 text-primary-ink", dot: "bg-brand-orange" }] : []),
    ...(manufacturingEnabled ? [{ key: "supplychain", label: "Supply Chain", Icon: Workflow, href: "/supply-chain/dashboard", active: "bg-primary-ink/10 text-primary-ink", dot: "bg-brand-orange" }] : []),
    ...(on("accounting") ? [{ key: "accounting", label: "Accounting", Icon: BookOpen, href: "/accounting/dashboard", active: "bg-primary-ink/10 text-primary-ink", dot: "bg-brand-orange" }] : []),
    ...(resourcesEnabled ? [{ key: "resources", label: "Resources", Icon: CalendarClock, href: "/resources/my-dashboard", active: "bg-primary-ink/10 text-primary-ink", dot: "bg-brand-orange" }] : []),
    ...(on("pax_console") ? [{ key: "pax", label: "PAX Console", Icon: Sparkles, href: "/pax-console", active: "bg-primary-ink/10 text-primary-ink", dot: "bg-brand-orange" }] : []),
    ...(reportingEnabled ? [{ key: "reporting", label: "Reporting", Icon: BarChart3, href: "/reporting", active: "bg-primary-ink/10 text-primary-ink", dot: "bg-brand-orange" }] : []),
    ...(on("studio") ? [{ key: "batch", label: "Studio", Icon: Layers, href: "/batch", active: "bg-primary-ink/10 text-primary-ink", dot: "bg-brand-orange" }] : []),
  ];
  const currentWs = WORKSPACES.find(w => w.key === department) ?? WORKSPACES[0]
    ?? { key: "none", label: "No modules", Icon: Shield, href: "/settings", active: "bg-stone-800 text-stone-400", dot: "bg-stone-500" };

  // The one nav link that best matches the current page (longest matching href).
  const activeHref = sections
    .flatMap(s => s.items.map(i => i.href))
    .filter(h => pathname === h || pathname.startsWith(h + "/"))
    .sort((a, b) => b.length - a.length)[0] ?? null;

  const userName = session?.user?.name || "User";
  const initials = userName.split(" ").slice(0, 2).map((w: string) => w[0]).join("").toUpperCase();

  return (
    <aside
      className={[
        "bg-nav border-r border-stone-800 flex flex-col h-screen overflow-hidden",
        "fixed inset-y-0 left-0 z-50",
        // Mobile: always w-64, transform controls visibility
        "w-64",
        isOpen ? "translate-x-0 shadow-2xl shadow-black/60 transition-transform duration-200" : "-translate-x-full transition-transform duration-200",
        // Desktop: sticky, width transitions on collapse
        collapsed
          ? "md:sticky md:top-0 md:translate-x-0 md:shadow-none md:w-0 md:min-w-0 md:border-r-0 md:transition-[width] md:duration-200 md:ease-in-out"
          : "md:sticky md:top-0 md:translate-x-0 md:shadow-none md:w-64 md:transition-[width] md:duration-200 md:ease-in-out",
      ].join(" ")}
    >
      {/* Logo */}
      <div className="h-11 shrink-0 px-4 border-b border-stone-800 flex items-center justify-between">
        <div className="flex items-start gap-2.5 min-w-0 flex-1">
          {orgSettings?.logoUrl ? (
            <img
              src={orgSettings.logoUrl}
              alt={orgSettings?.displayName || orgSettings?.name || "Logo"}
              className="h-8 w-auto object-contain"
            />
          ) : (
            <div className="flex items-center gap-2.5">
              <OrgInitials name={orgSettings?.displayName || orgSettings?.name || ""} />
              <span className="text-[15px] font-semibold text-white tracking-tight leading-snug">
                {orgSettings?.displayName || orgSettings?.name || "Prime Accountax"}
              </span>
            </div>
          )}
        </div>
        <button
          onClick={onClose}
          className="md:hidden p-1 rounded hover:bg-stone-800 text-stone-500 hover:text-stone-300 shrink-0"
          aria-label="Close menu"
        >
          <X size={16} />
        </button>
      </div>

      {/* Workspace switcher (dropdown) */}
      <div className="px-3 py-2 border-b border-stone-800 relative">
        <button
          onClick={() => setWsOpen(o => !o)}
          className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-md border border-stone-700 hover:bg-stone-800 transition-colors"
        >
          <span className={`flex items-center gap-2 text-[13px] font-semibold rounded px-1.5 py-0.5 ${currentWs.active}`}>
            <currentWs.Icon size={15} />
            {currentWs.label}
          </span>
          <ChevronDown size={13} className={`text-stone-500 transition-transform ${wsOpen ? "rotate-180" : ""}`} />
        </button>
        {wsOpen && (
          <>
            <div className="fixed inset-0 z-40" onClick={() => setWsOpen(false)} />
            <div className="absolute left-3 right-3 mt-1 z-50 bg-stone-900 border border-stone-700 rounded-lg shadow-2xl shadow-black/50 overflow-hidden py-1">
              {WORKSPACES.map(w => (
                <button
                  key={w.key}
                  onClick={() => { router.push(w.href); setWsOpen(false); onClose?.(); }}
                  className={`w-full flex items-center gap-2.5 px-3 py-2 text-[13px] font-medium text-left transition-colors ${
                    w.key === department ? w.active : "text-stone-200 hover:bg-stone-800 hover:text-stone-50"
                  }`}
                >
                  <w.Icon size={15} />
                  {w.label}
                  {w.key === department && <Check size={12} className="ml-auto" />}
                </button>
              ))}
            </div>
          </>
        )}
      </div>

      <nav className="flex-1 overflow-y-auto py-3 px-2 flex flex-col">
        <div className="flex-1">
          {sections.map((sec, si) => {
            const collapsible = (sec as any).collapsible as boolean | undefined;
            const SecIcon = (sec as any).icon as any;
            if (collapsible) {
              return <FlyoutGroup key={si} label={sec.label ?? ""} Icon={SecIcon} items={sec.items} onNavigate={() => onClose?.()} />;
            }
            return (
            <div key={si} className={si > 0 ? "mb-3 pt-3 border-t border-stone-800" : "mb-3"}>
              {sec.label && (
                // Brand orange, upper-case group headings with a rule between
                // groups — the same in every module. Literal classes only.
                <div className="px-3 mb-1.5 text-[11px] font-bold uppercase text-brand-orange tracking-wider">
                  {sec.label}
                </div>
              )}
              {sec.items.map((item, idx) => {
                const Icon = item.icon;
                // Supply Chain's "Production Schedule" and "Production Orders"
                // deliberately share one href (mo-console.tsx is both boards
                // at once). Without this, both would light up as "active"
                // simultaneously whenever that shared page is open, which
                // reads as a broken nav rather than "these are aliases" — so
                // only the first item claiming a given href within this
                // section is eligible to show as current.
                const isFirstWithHref = sec.items.findIndex(i => i.href === item.href) === idx;
                // Only the MOST specific matching link lights up: Production
                // Orders is /supply-chain, a prefix of every Supply Chain page,
                // so a plain prefix test lit it beside the real page's link.
                const isActive = isFirstWithHref && item.href === activeHref;
                return (
                  <Link
                    // Not always unique: Supply Chain's "Production Schedule"
                    // and "Production Orders" deliberately share one href
                    // (mo-console.tsx is both boards at once) — key on label
                    // too so React doesn't collide on the href alone.
                    key={`${item.href}-${item.label}`}
                    href={item.href}
                    onClick={onClose}
                    className={`relative w-full flex items-center gap-3 px-3 py-2 rounded-md text-[15px] transition-colors mb-0.5 ${
                      isActive
                        // Brand: navy text on a navy tint, with an orange marker
                        // on the left edge — the same in every module.
                        ? "bg-blue-500/10 text-primary-ink font-semibold before:absolute before:left-0 before:top-1.5 before:bottom-1.5 before:w-[3px] before:rounded-full before:bg-brand-orange"
                        : "text-stone-200 font-medium hover:bg-stone-900 hover:text-stone-50"
                    }`}
                  >
                    <Icon
                      size={17}
                      strokeWidth={isActive ? 2.25 : 1.9}
                      className={isActive
                        ? "text-primary-ink"
                        : "text-stone-400"}
                    />
                    <span className="flex-1">{item.label}</span>
                    {item.count != null && item.count > 0 && (
                      <span
                        className={`text-[10px] font-semibold px-1.5 py-0.5 rounded ${
                          (item as any).urgent
                            ? "bg-rose-500 text-white"
                            : isActive
                              ? "bg-primary-ink/15 text-primary-ink"
                              : "bg-stone-800 text-stone-400"
                        }`}
                      >
                        {item.count}
                      </span>
                    )}
                  </Link>
                );
              })}
            </div>
            );
          })}
        </div>
      </nav>

      <div className="p-3 border-t border-stone-800">
        <div className="flex items-center gap-2.5 px-2 py-1.5">
          <div className="w-8 h-8 rounded-full bg-primary flex items-center justify-center text-white text-[12px] font-semibold shrink-0">
            {initials}
          </div>
          <div className="flex-1 min-w-0">
            <div className="text-[13px] font-semibold text-white truncate">{userName}</div>
            <div className="text-[11px] text-stone-400 truncate">{(session?.user as any)?.role || "User"}</div>
          </div>
          <button
            onClick={() => signOut({ callbackUrl: "/login" })}
            className="p-1 rounded hover:bg-stone-800 text-stone-500 hover:text-stone-300"
            title="Sign out"
          >
            <LogOut size={14} />
          </button>
        </div>
      </div>
    </aside>
  );
}

/**
 * Stand-in for an organisation that has not uploaded a logo yet: its own
 * initials in a neutral tile. The top-left corner belongs to the CLIENT's
 * brand (upload it in Settings → Company), never to ours.
 */
function OrgInitials({ name }: { name: string }) {
  const initials = name.split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]).join("").toUpperCase() || "?";
  return (
    <div className="w-7 h-7 shrink-0 rounded-md bg-stone-800 text-stone-200 flex items-center justify-center text-[11px] font-bold" aria-hidden="true">
      {initials}
    </div>
  );
}

/**
 * A nav group that reveals its items as a floating panel to the side on hover
 * (QBO-rail style) — portaled to <body> so the sidebar's scroll never clips it,
 * and positioned next to the header so it doesn't push the other sections.
 */
function FlyoutGroup({ label, Icon, items, onNavigate }: {
  label: string;
  Icon: React.ComponentType<{ size?: number | string; strokeWidth?: number | string; className?: string }>;
  items: NavItem[];
  onNavigate: () => void;
}) {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const [theme, setTheme] = useState<string>("");
  const btnRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const timer = useRef<any>(null);
  const active = items.some(i => pathname === i.href || pathname.startsWith(i.href + "/"));

  const openNow = () => {
    if (timer.current) clearTimeout(timer.current);
    const r = btnRef.current?.getBoundingClientRect();
    if (r) {
      // Keep the whole panel on screen: near the bottom of the sidebar it
      // opens upward instead of running off the window (Setup was cut off).
      const estHeight = 48 + items.length * 40;
      const top = Math.max(8, Math.min(Math.round(r.top), window.innerHeight - estHeight - 8));
      setPos({ left: Math.round(r.right + 6), top });
    }
    // The panel is portaled to <body>, outside the themed app shell — carry the
    // active theme across so it isn't stuck on the default (dark) tokens.
    setTheme(document.querySelector("[data-theme]")?.getAttribute("data-theme") ?? "");
    setOpen(true);
  };
  const closeSoon = () => { timer.current = setTimeout(() => setOpen(false), 160); };
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  // The estimate above is only a first guess; once the panel is in the DOM,
  // measure it and pull it up if its real height still runs past the window.
  useLayoutEffect(() => {
    if (!open || !pos || !panelRef.current) return;
    const h = panelRef.current.offsetHeight;
    const top = Math.max(8, Math.min(pos.top, window.innerHeight - h - 8));
    if (top !== pos.top) setPos({ left: pos.left, top });
  }, [open, pos]);

  return (
    <div className="mb-3 pt-3 border-t border-stone-800" onMouseEnter={openNow} onMouseLeave={closeSoon}>
      <button ref={btnRef} onClick={openNow}
        className={`w-full flex items-center gap-3 px-3 py-2 rounded-md text-[15px] font-semibold transition-colors ${active ? "bg-primary-ink/10 text-primary-ink" : open ? "bg-stone-900 text-stone-50" : "text-stone-200 hover:bg-stone-900 hover:text-stone-50"}`}>
        <Icon size={17} strokeWidth={2} className={active ? "text-primary-ink" : "text-stone-400"} />
        <span className="flex-1 text-left">{label}</span>
        <ChevronRight size={13} className="text-stone-500" />
      </button>
      {open && pos && typeof document !== "undefined" && createPortal(
        <div data-theme={theme || undefined}>
          <div ref={panelRef} style={{ position: "fixed", left: pos.left, top: pos.top }} onMouseEnter={openNow} onMouseLeave={closeSoon}
            className="z-[60] bg-stone-900 border border-stone-700 rounded-lg shadow-2xl shadow-black/50 py-2 min-w-[220px] max-h-[calc(100vh-16px)] overflow-y-auto">
            <div className="px-3 pb-1.5 text-[11px] font-bold text-brand-orange uppercase tracking-wider">{label}</div>
            {items.map(item => {
              const Ic = item.icon;
              const isActive = pathname === item.href || pathname.startsWith(item.href + "/");
              return (
                <Link key={item.href} href={item.href} onClick={() => { setOpen(false); onNavigate(); }}
                  className={`flex items-center gap-3 px-3 py-2 text-[15px] transition-colors ${isActive ? "bg-primary-ink/10 text-primary-ink font-semibold" : "text-stone-200 font-medium hover:bg-stone-800 hover:text-stone-50"}`}>
                  <Ic size={17} className={isActive ? "text-primary-ink" : "text-stone-400"} />
                  {item.label}
                </Link>
              );
            })}
          </div>
        </div>, document.body)}
    </div>
  );
}
