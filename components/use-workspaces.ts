"use client";

// The list of modules ("workspaces") the signed-in organisation owns, and which
// one the current URL belongs to. Shared by the sidebar (narrow screens, where
// it is a dropdown) and the top bar (wide screens, where it is a row of tabs),
// so the two can never disagree about which modules exist or which is active.

import { useState, useEffect } from "react";
import { usePathname } from "next/navigation";
import {
  ArrowLeftRight, Package, Workflow, BookOpen, CalendarClock, Sparkles, Layers, Shield, Boxes,
} from "lucide-react";
import type { ComponentType } from "react";
import { useData } from "./data-provider";
import { hasModule, type ModuleKey } from "@/lib/modules";
import { useJob } from "@/components/use-job";
import { EDITION_WORKSPACES, isDyehouseEdition } from "@/lib/dyehouse-edition";

export type Department = "ar" | "ap" | "reporting" | "batch" | "accounting" | "supplychain" | "processing" | "resources" | "pax";

export interface Workspace {
  key: string;
  label: string;
  Icon: ComponentType<{ size?: number | string; strokeWidth?: number | string; className?: string }>;
  href: string;
  /** Literal Tailwind classes for the active state (never built at runtime). */
  active: string;
  /** Per-module tile colours for the top-bar tabs (literal classes). */
  tile: string;
  tileActive: string;
}

export function useWorkspaces() {
  const pathname = usePathname();
  const { orgSettings } = useData();
  const { job: lockedJob } = useJob();
  // Determine active department from URL
  const isPayables    = pathname.startsWith("/payables");
  const isReporting   = pathname.startsWith("/reporting");
  const isBatch       = pathname.startsWith("/batch");
  const isSupplyChain = pathname.startsWith("/supply-chain");
  const isAccounting  = pathname.startsWith("/accounting");
  const isResources   = pathname.startsWith("/resources");
  const isPax         = pathname.startsWith("/pax-console");
  // Processing (toll and contract processing) owns the screens that only make sense for goods a customer owns. Their URLs stay under
  // /supply-chain so no bookmark or link moves; they are named here, and checked before isSupplyChain.
  const isProcessing =
    pathname.startsWith("/supply-chain/customer-orders") || pathname.startsWith("/supply-chain/samples") || pathname.startsWith("/supply-chain/colour-approvals") || pathname.startsWith("/supply-chain/colour-memory") || pathname.startsWith("/supply-chain/customer-stock") || pathname.startsWith("/supply-chain/customer-deliveries") ||
    pathname.startsWith("/supply-chain/loss-claims") || pathname.startsWith("/supply-chain/customer-statement") || pathname.startsWith("/supply-chain/rework-returns") || pathname.startsWith("/supply-chain/dye-lots") || pathname.startsWith("/supply-chain/on-time") ||
    pathname.startsWith("/supply-chain/margin") || pathname.startsWith("/supply-chain/customer-materials") ||
    pathname.startsWith("/supply-chain/loads") || pathname.startsWith("/supply-chain/load-reports") ||
    pathname.startsWith("/supply-chain/formulas") || pathname.startsWith("/supply-chain/schedule") || pathname.startsWith("/supply-chain/station") ||
    pathname.startsWith("/supply-chain/dyehouse") || pathname.startsWith("/supply-chain/late") || pathname.startsWith("/supply-chain/jobs") || pathname.startsWith("/supply-chain/my-work") || pathname.startsWith("/supply-chain/users") || pathname.startsWith("/supply-chain/setup") || pathname.startsWith("/supply-chain/guide") || pathname.startsWith("/supply-chain/approval-card");
  // Work Centres alone serves BOTH workspaces (BOM operations and manufacturing orders cost labour from it), so landing on it keeps
  // whichever of the two the user came from; with neither remembered it is Supply Chain.
  const isProcessingShared = pathname.startsWith("/supply-chain/work-centres");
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
  const [lastDept, setLastDept] = useState<Department>(() => {
    if (typeof window === "undefined") return "ar";
    return ((localStorage.getItem("pa:lastDept") as Department) || "ar");
  });
  // Reorder suggestions and stock adjustments stay Supply Chain screens too. Chasing money opens the Collections Board; raising an invoice or taking a payment opens a document under /accounting. From Dyeing it keeps that menu; from every
  // other workspace it behaves as before.
  const isBorrowedByProcessing = lastDept === "processing" &&
    (pathname === "/board" || pathname.startsWith("/supply-chain/reorder") || pathname.startsWith("/supply-chain/adjustments") ||
    pathname.startsWith("/accounting/new/") || pathname.startsWith("/accounting/transactions/"));
  const pathDepartment: Department | null =
    (isChrome || isSharedEntity || isProcessingShared || isBorrowedByProcessing) ? null
    : isPax ? "pax"
    : isResources ? "resources"
    : isProcessing ? "processing"
    : isSupplyChain ? "supplychain" : isAccounting ? "accounting" : isBatch ? "batch" : isReporting ? "reporting"
    : isPayables ? "ap"
    : "ar";
  useEffect(() => {
    if (pathDepartment) { setLastDept(pathDepartment); try { localStorage.setItem("pa:lastDept", pathDepartment); } catch {} }
  }, [pathDepartment]);
  // Every workspace is gated by the org's modules (lib/modules.ts), the core
  // four included — they used to be drawn unconditionally, so unticking one in
  // the admin portal changed nothing.
  const on = (k: ModuleKey) => hasModule(orgSettings?.enabledModules, k);
  const deptVisible: Record<Department, boolean> = {
    ar: on("receivables"), ap: on("payables"), accounting: on("accounting"), batch: on("studio"),
    supplychain: on("manufacturing"), processing: on("customer_stock"), resources: on("resources"), pax: on("pax_console"),
    // Reporting is no longer a workspace (removed 2026-12-19, see CLAUDE.md).
    // Kept false so a stale remembered `pa:lastDept` of "reporting" falls
    // back to the first real workspace instead of drawing the old menu.
    reporting: false,
  };
  // Dyehouse edition: the other workspaces are hidden, exactly as if the organisation did not have them in the menu.
  const edition = isDyehouseEdition(orgSettings?.dyehouseEdition, orgSettings?.enabledModules);
  if (edition) (Object.keys(deptVisible) as Department[]).forEach((d) => { if (!EDITION_WORKSPACES.includes(d)) deptVisible[d] = false; });
  // Someone held to their dye house job works in Dyeing; the wider Supply Chain menu is not theirs.
  if (lockedJob) deptVisible.supplychain = false;
  // A module the org doesn't have never supplies the nav — not from the URL
  // (the page itself shows ModuleGate's notice) and not from a remembered
  // lastDept. Fall back to the first workspace the org does have.
  const wanted: Department = pathDepartment
    ?? (isProcessingShared ? (lastDept === "processing" && deptVisible.processing ? "processing" : "supplychain") : lastDept);
  const department: Department = deptVisible[wanted] ? wanted
    : (["ar", "ap", "supplychain", "processing", "accounting", "resources", "pax", "reporting", "batch"] as Department[]).find(d => deptVisible[d]) ?? wanted;

  const manufacturingEnabled = on("manufacturing");
  const resourcesEnabled = on("resources");
  const TILE = "bg-stone-800 text-stone-300";
  const TILE_ON = "bg-primary-ink/15 text-primary-ink";
  const ACTIVE = "bg-primary-ink/10 text-primary-ink";
  const owned: Workspace[] = [
    ...(on("receivables") ? [{ key: "ar", label: "Receivables", Icon: ArrowLeftRight, href: "/dashboard", active: ACTIVE, tile: TILE, tileActive: TILE_ON }] : []),
    ...(on("payables") ? [{ key: "ap", label: "Payables", Icon: Package, href: "/payables/dashboard", active: ACTIVE, tile: TILE, tileActive: TILE_ON }] : []),
    ...(manufacturingEnabled ? [{ key: "supplychain", label: "Supply Chain", Icon: Workflow, href: "/supply-chain/dashboard", active: ACTIVE, tile: TILE, tileActive: TILE_ON }] : []),
    // Owned by the customer-owned-stock module (which a tolling org already has); its screens are listed in the sidebar.
    ...(on("customer_stock") ? [{ key: "processing", label: "Dyeing", Icon: Boxes, href: "/supply-chain/customer-stock", active: ACTIVE, tile: TILE, tileActive: TILE_ON }] : []),
    ...(on("accounting") ? [{ key: "accounting", label: "Accounting", Icon: BookOpen, href: "/accounting/dashboard", active: ACTIVE, tile: TILE, tileActive: TILE_ON }] : []),
    ...(resourcesEnabled ? [{ key: "resources", label: "Resources", Icon: CalendarClock, href: "/resources/my-dashboard", active: ACTIVE, tile: TILE, tileActive: TILE_ON }] : []),
    ...(on("pax_console") ? [{ key: "pax", label: "PAX Intelligence", Icon: Sparkles, href: "/pax-console", active: ACTIVE, tile: TILE, tileActive: TILE_ON }] : []),
    ...(on("studio") ? [{ key: "batch", label: "Studio", Icon: Layers, href: "/batch", active: ACTIVE, tile: TILE, tileActive: TILE_ON }] : []),
  ];
  const workspaces = owned.filter((w) => (!edition || EDITION_WORKSPACES.includes(w.key)) && !(lockedJob && w.key === "supplychain"));
  const current: Workspace = workspaces.find(w => w.key === department) ?? workspaces[0]
    ?? { key: "none", label: "No modules", Icon: Shield, href: "/settings", active: "bg-stone-800 text-stone-400", tile: TILE, tileActive: TILE };

  return { department, workspaces, current, on };
}
