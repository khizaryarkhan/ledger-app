"use client";

import { useEffect, ReactNode } from "react";
import Link from "next/link";
import { X, Check, AlertCircle, ArrowLeft, RefreshCw } from "lucide-react";
import { t, Drawer } from "@/components/form-kit";
import { useData } from "@/components/data-provider";
import { fmt, localToday } from "@/lib/format";
import { ReportExportMenu } from "@/components/report-export-menu";
import type { ReportExportModel } from "@/lib/reports/export-model";

/**
 * Standard wrapper for a single accounting report page — back-link to the
 * reports hub, title, refresh button, and the report body. Shared by
 * finance/procurement/sales/stock report components. Deliberately NO icon
 * avatar next to the title — the Board / Chart of Accounts / Products &
 * Services header (list-view.tsx's ListPageHeader) never has one, plain
 * title + subtitle only, so a report page that bolts one on reads as a
 * different product from the rest of the app.
 */
export function ReportShell({ title, sub, children, onRefresh, loading, exportModel }: { title: string; sub: string; icon: any; children: ReactNode; onRefresh: () => void; loading: boolean; /** Pass the report's export model to get the Export menu (Excel / PDF / Print). Omit for no menu. */ exportModel?: ReportExportModel | null }) {
  // Every report says whose figures these are, in what currency, and when they were run: a snapshot report (stock,
  // open orders) has no date parameter, so the run date is the only "as at" it can state.
  let org: { name: string; displayName: string | null; currency: string } | null = null;
  try { org = useData().orgSettings; } catch { org = null; }
  const orgName = org ? (org.displayName || org.name) : "";
  return (
    <div className="flex flex-col h-[calc(100vh-44px)]">
      <div className="px-6 py-4 border-b border-stone-800 bg-stone-950 flex-shrink-0 flex items-start justify-between gap-4 flex-wrap">
        <div className="min-w-0">
          <Link href="/accounting/reports" className="inline-flex items-center gap-1 text-[11px] text-stone-500 hover:text-stone-300 mb-1.5"><ArrowLeft size={12} /> All reports</Link>
          <h1 className="text-[20px] font-semibold text-white tracking-tight">{title}</h1>
          <p className="text-[13px] text-stone-400 mt-0.5">{sub}</p>
          {orgName && <p className="text-[11px] text-stone-500 mt-1">{orgName} · Currency {org?.currency} · Run on {fmt.shortDate(localToday())}</p>}
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {exportModel !== undefined && <ReportExportMenu model={exportModel} />}
          <button onClick={onRefresh} className="p-2 rounded-lg hover:bg-stone-800 text-stone-500 shrink-0" title="Refresh"><RefreshCw size={15} className={loading ? "animate-spin" : ""} /></button>
        </div>
      </div>
      <div className="flex-1 overflow-y-auto px-6 py-4"><div className="mx-auto w-full max-w-[1400px]">{children}</div></div>
    </div>
  );
}

export const Badge = ({ children, variant = "neutral", size = "sm" }: { children: ReactNode; variant?: string; size?: string }) => {
  const variants: Record<string, string> = {
    neutral: "bg-stone-800 text-stone-300 ring-stone-700",
    blue: "bg-blue-500/15 text-blue-400 ring-blue-500/30",
    green: "bg-emerald-500/15 text-emerald-400 ring-emerald-500/30",
    yellow: "bg-amber-500/15 text-amber-400 ring-amber-500/30",
    red: "bg-rose-500/15 text-rose-400 ring-rose-500/30",
    purple: "bg-violet-500/15 text-violet-400 ring-violet-500/30",
    orange: "bg-orange-500/15 text-orange-400 ring-orange-500/30",
  };
  const sizes: Record<string, string> = { sm: "text-[11px] px-2 py-0.5", md: "text-[12px] px-2.5 py-1" };
  return <span className={`inline-flex items-center gap-1 rounded-md ring-1 ring-inset font-semibold ${variants[variant]} ${sizes[size]}`}>{children}</span>;
};

export const stageBadge = (stage: string) => {
  const map: Record<string, string> = {
    "New": "neutral",
    "Scheduled": "blue", "Reminder Scheduled": "blue",
    "Reminder Sent": "blue",
    "Second Notice": "purple",
    "Final Notice": "purple",
    "Awaiting": "purple", "Awaiting Reply": "purple",
    "Promised": "yellow", "Promise to Pay": "yellow",
    "Disputed": "red",
    "Escalated": "red",
    "On Hold": "orange",
    "Closed": "green",
  };
  return map[stage] || "neutral";
};

export const dueStatusBadge = (status: string) => {
  const map: Record<string, string> = { "Paid": "green", "Overdue": "red", "Due Today": "orange", "Due Soon": "yellow", "Not Due": "neutral", "Written Off": "neutral" };
  return map[status] || "neutral";
};

export const Button = ({ children, variant = "primary", size = "md", onClick, disabled, icon: Icon, type = "button", className = "", title }: any) => {
  const variants: Record<string, string> = {
    primary: "bg-emerald-500 text-white hover:bg-emerald-400 disabled:bg-stone-700 disabled:text-stone-500",
    secondary: "bg-stone-800 text-stone-200 ring-1 ring-stone-700 hover:bg-stone-700 hover:ring-stone-600 disabled:opacity-50 disabled:cursor-not-allowed",
    ghost: "text-stone-400 hover:bg-stone-800 hover:text-stone-100",
    danger: "bg-rose-600 text-white hover:bg-rose-500",
  };
  // Portal buttons are 12–13px at weight 600 — never 14px, which is what
  // text-sm gave and is why buttons read heavier here than in the portal.
  const sizes: Record<string, string> = { sm: "h-7 px-2.5 text-[12px] gap-1.5", md: "h-9 px-3.5 text-[13px] gap-2", lg: "h-10 px-4 text-[13px] gap-2" };
  return (
    <button type={type} onClick={onClick} disabled={disabled} title={title}
      className={`inline-flex items-center justify-center font-semibold rounded-md transition-colors ${variants[variant]} ${sizes[size]} ${className}`}>
      {Icon && <Icon size={size === "sm" ? 13 : 15} strokeWidth={2} />}
      {children}
    </button>
  );
};

export const Input = ({ value, onChange, placeholder, type = "text", className = "", icon: Icon, ...rest }: any) => (
  <div className={`relative ${className}`}>
    {Icon && <Icon size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-stone-500" strokeWidth={2} />}
    <input type={type} value={value ?? ""} onChange={onChange} placeholder={placeholder}
      className={`w-full h-9 ${Icon ? "pl-8" : "pl-3"} pr-3 text-[13px] rounded-md border border-stone-700 bg-stone-800/60 text-white placeholder-stone-500 focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none transition-colors`}
      {...rest} />
  </div>
);

export const Select = ({ value, onChange, options, placeholder, className = "" }: any) => (
  <select value={value ?? ""} onChange={onChange}
    className={`h-9 px-3 pr-8 text-[13px] rounded-md border border-stone-700 bg-stone-800/60 text-stone-200 focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none appearance-none bg-no-repeat ${className}`}
    style={{ backgroundImage: `url("data:image/svg+xml;charset=US-ASCII,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 24 24' fill='none' stroke='%2378716c' stroke-width='2'%3E%3Cpath d='M6 9l6 6 6-6'/%3E%3C/svg%3E")`, backgroundPosition: "right 0.5rem center", backgroundSize: "12px" }}>
    {placeholder && <option value="">{placeholder}</option>}
    {options.map((o: any) => <option key={o.value || o} value={o.value || o}>{o.label || o}</option>)}
  </select>
);

export const Card = ({ children, className = "", padding = "md", ...rest }: any) => {
  const pad: Record<string, string> = { none: "", sm: "p-3", md: "p-5", lg: "p-6" };
  return <div className={`bg-card rounded-lg border border-stone-800 shadow-sm shadow-stone-950/5 ${pad[padding]} ${className}`} {...rest}>{children}</div>;
};

/**
 * A form opens in a SIDE DRAWER. `Modal` keeps its name and its props only so
 * that ~30 call sites did not each have to be rewritten — it renders
 * form-kit's `Drawer`, which is the single implementation of this chrome.
 *
 * `center` is the documented exception and nothing else: a short yes/no
 * confirmation with no form in it ("Delete this?"). A three-line confirm in a
 * full-height side panel is worse, and none of the drawer's justifications —
 * keeping the list behind it visible, giving a long form full height, pinning
 * the primary action — apply to it.
 *
 * Sizes map onto the drawer's, which top out narrower on purpose: a panel
 * wider than max-w-4xl has stopped being a side panel.
 */
export const Modal = ({ open, onClose, title, subtitle, children, size = "md", footer, center }: any) => {
  if (!open) return null;
  if (center) {
    const sizes: Record<string, string> = { sm: "max-w-md", md: "max-w-2xl", lg: "max-w-4xl", xl: "max-w-6xl" };
    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm" onClick={onClose}>
        <div className={`bg-stone-900 border border-stone-800 rounded-lg shadow-2xl w-full ${sizes[size]} max-h-[92vh] flex flex-col`} onClick={(e) => e.stopPropagation()}>
          <div className="flex items-center justify-between px-5 py-4 border-b border-stone-800">
            <h3 className={t.heading}>{title}</h3>
            <button onClick={onClose} className="p-1 rounded-md text-stone-500 hover:text-stone-200 hover:bg-stone-800 transition-colors"><X size={18} /></button>
          </div>
          <div className="flex-1 overflow-y-auto">{children}</div>
          {footer && <div className="px-5 py-3.5 border-t border-stone-800 flex items-center justify-end gap-2 bg-stone-950/50 rounded-b-lg">{footer}</div>}
        </div>
      </div>
    );
  }
  const drawerSize = ({ sm: "md", md: "xl", lg: "2xl", xl: "2xl" } as Record<string, any>)[size] ?? "lg";
  return (
    <Drawer
      title={title}
      subtitle={subtitle}
      onClose={onClose}
      size={drawerSize}
      // Every existing call site's children already carry their own px-5/py-5.
      pad={false}
      // The old footer slot was a right-aligned flex row; call sites pass bare
      // <Button>s and rely on it, so the row moves with them.
      footer={footer && <div className="flex items-center justify-end gap-2">{footer}</div>}
    >
      {children}
    </Drawer>
  );
};

export const EmptyState = ({ icon: Icon, title, description, action }: any) => (
  <div className="flex flex-col items-center justify-center py-16 px-6 text-center">
    <div className="w-12 h-12 rounded-full bg-stone-800 flex items-center justify-center mb-4">
      <Icon size={20} className="text-stone-500" strokeWidth={1.75} />
    </div>
    <h3 className={`${t.heading} mb-1`}>{title}</h3>
    <p className={`${t.hint} max-w-sm mb-5`}>{description}</p>
    {action}
  </div>
);

/** Takes the whole `toast` object. Typed on purpose: seven screens once passed `message=` instead, which drew nothing, so
 *  every error on them was silent. */
export const Toast = ({ toast, onClose }: { toast: { message: ReactNode; type: string } | null; onClose: () => void }) => {
  useEffect(() => {
    if (toast) { const t = setTimeout(onClose, toast.type === "error" ? 8000 : 3500); return () => clearTimeout(t); }
  }, [toast, onClose]);
  if (!toast) return null;
  const variants: Record<string, string> = { success: "bg-emerald-600", error: "bg-rose-600", info: "bg-stone-800 border border-stone-700" };
  return (
    <div role={toast.type === "error" ? "alert" : "status"} className="fixed top-14 left-1/2 -translate-x-1/2 z-[70] max-w-md">
      {/* At the top: a drawer pins its Save button bottom right, and a message there covers it. */}
      <div className={`animate-toast ${variants[toast.type] || variants.info} text-white px-4 py-2.5 rounded-lg shadow-xl text-[13px] font-medium flex items-center gap-2`}>
        {toast.type === "success" && <Check size={16} />}
        {toast.type === "error" && <AlertCircle size={16} />}
        {toast.message}
      </div>
    </div>
  );
};

export const RegionFilter = ({ value, onChange }: { value: string; onChange: (v: string) => void }) => {
  const { REGIONS } = require("@/lib/regions");
  return (
    <select value={value} onChange={e => onChange(e.target.value)}
      className="h-9 px-3 pr-8 text-[13px] rounded-md border border-stone-700 bg-stone-800/60 text-stone-200 focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none appearance-none bg-no-repeat"
      style={{ backgroundImage: `url("data:image/svg+xml;charset=US-ASCII,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 24 24' fill='none' stroke='%2378716c' stroke-width='2'%3E%3Cpath d='M6 9l6 6 6-6'/%3E%3C/svg%3E")`, backgroundPosition: "right 0.5rem center", backgroundSize: "12px" }}>
      <option value="">All regions</option>
      {REGIONS.map((r: any) => <option key={r.id} value={r.id}>{r.label}</option>)}
    </select>
  );
};
