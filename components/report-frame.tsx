"use client";

/**
 * The one frame every report is built from, so the reports read as one product: the same period controls, the same
 * toolbar, the same centred title block, the same sheet, and (for the reports that have one) the same Customise
 * panel. A report supplies its content and its rules; it does not draw its own chrome.
 */
import { useEffect, useState, type ReactNode } from "react";
import { ArrowDown, ArrowUp, ChevronsDownUp, ChevronsUpDown, Loader, SlidersHorizontal, X } from "lucide-react";
import { fmt } from "@/lib/format";
import { AS_OF_PRESETS, RANGE_PRESETS } from "@/lib/accounting/report-periods";
import { controlCompact, controlCompactIcon, Drawer, SelectField } from "@/components/form-kit";
import {
  addColumnKey, moveColumnKey, removeColumnKey, sanitizeColumnKeys, type ColumnDef,
} from "@/lib/reports/columns";
import type { useAsAtPeriod, useRangePeriod } from "@/components/use-report-period";

export const reportLabel = "block text-[11px] uppercase tracking-wider text-stone-500 mb-1";

/** A negative figure in brackets, the way a statement shows it. Every report uses this one. */
export const fmtSigned = (n: number): string => (n < 0 ? `(${fmt.num2(Math.abs(n))})` : fmt.num2(n));

/** Report period + From + To. */
export function RangeControls({ period }: { period: ReturnType<typeof useRangePeriod> }) {
  return (
    <>
      <div><label className={reportLabel}>Report period</label>
        <SelectField value={period.preset} onChange={(e) => period.setPreset(e.target.value)} className="h-8 min-w-[200px] text-[12px]">
          {RANGE_PRESETS.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
        </SelectField>
      </div>
      <div><label className={reportLabel}>From</label>
        <input type="date" value={period.from} max={period.to} onChange={(e) => period.setFrom(e.target.value)} className={controlCompact} /></div>
      <div><label className={reportLabel}>To</label>
        <input type="date" value={period.to} min={period.from} onChange={(e) => period.setTo(e.target.value)} className={controlCompact} /></div>
    </>
  );
}

/** As at preset + date, for a point-in-time report. */
export function AsAtControls({ period }: { period: ReturnType<typeof useAsAtPeriod> }) {
  return (
    <>
      <div><label className={reportLabel}>Report period</label>
        <SelectField value={period.preset} onChange={(e) => period.setPreset(e.target.value)} className="h-8 min-w-[200px] text-[12px]">
          {AS_OF_PRESETS.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
        </SelectField>
      </div>
      <div><label className={reportLabel}>As at</label>
        <input type="date" value={period.asOf} onChange={(e) => period.setAsOf(e.target.value)} className={controlCompact} /></div>
    </>
  );
}

/** Controls on the left, actions (collapse, Customise, spinner) pushed to the right. */
export function ReportToolbar({ children, actions }: { children?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-end gap-3 mb-4">
      {children}
      {actions && <div className="flex items-center gap-2 ml-auto">{actions}</div>}
    </div>
  );
}

const iconButton = "h-8 w-8 grid place-items-center rounded-lg border border-stone-700 text-stone-400 hover:text-stone-200 hover:bg-stone-800";

export function CollapseButtons({ onCollapse, onExpand }: { onCollapse: () => void; onExpand: () => void }) {
  return (
    <>
      <button onClick={onCollapse} title="Collapse all" className={iconButton}><ChevronsDownUp size={14} /></button>
      <button onClick={onExpand} title="Expand all" className={iconButton}><ChevronsUpDown size={14} /></button>
    </>
  );
}

export function CustomiseButton({ onClick }: { onClick: () => void }) {
  return (
    <button onClick={onClick} className="h-8 inline-flex items-center gap-1.5 rounded-lg border border-stone-600 bg-stone-800 px-3 text-[12px] font-medium text-stone-100 hover:bg-stone-700">
      <SlidersHorizontal size={13} /> Customise
    </button>
  );
}

export function Spinner({ show }: { show: boolean }) {
  return show ? <Loader size={16} className="animate-spin text-stone-500" /> : null;
}

/** Entity, report name and period, centred above the figures — the way a statement is presented. */
export function ReportTitleBlock({ entity, title, periodLine, note }: { entity?: string; title: string; periodLine?: string; note?: string }) {
  return (
    <div className="text-center px-4 py-4">
      <div className="text-[15px] font-semibold text-stone-100">{entity ?? ""}</div>
      <div className="text-[13px] font-semibold text-stone-300 mt-0.5">{title}</div>
      {periodLine && <div className="text-[12px] text-stone-400 mt-0.5">{periodLine}</div>}
      {note && <div className="text-[11px] text-stone-500 mt-0.5">{note}</div>}
    </div>
  );
}

/**
 * The report's card. `narrow` is for a one-figure-per-line statement (centred, readable width); the default fills the
 * canvas for a table with several columns. Either way it sits in the middle of the page, never against the left edge.
 */
export function ReportSheet({ children, narrow = false }: { children: ReactNode; narrow?: boolean }) {
  return (
    <div className={`rounded-lg bg-stone-900 border border-stone-800 overflow-hidden mx-auto w-full ${narrow ? "max-w-4xl" : ""}`}>
      {children}
    </div>
  );
}

/** A report's chosen columns, kept per browser. What was stored is untrusted, so it is re-checked on the way in. */
export function useStoredColumns(storeKey: string, valid: ReadonlySet<string>, defaults: readonly string[]) {
  const [columns, setColumns] = useState<string[]>([...defaults]);
  useEffect(() => {
    try {
      const raw = localStorage.getItem(storeKey);
      if (raw) setColumns(sanitizeColumnKeys(JSON.parse(raw), valid, defaults));
    } catch { /* unreadable: keep the default */ }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storeKey]);
  function change(next: string[]) {
    const clean = sanitizeColumnKeys(next, valid, defaults);
    setColumns(clean);
    try { localStorage.setItem(storeKey, JSON.stringify(clean)); } catch { /* storage blocked: the choice still applies this visit */ }
  }
  return [columns, change] as const;
}

/** Customise → Columns: Reorder what is shown, or add and remove from the full list under More columns. */
export function ColumnsDrawer({ registry, groups, columns, defaults, onChange, onClose }: {
  registry: readonly ColumnDef[];
  groups: readonly string[];
  columns: string[];
  defaults: readonly string[];
  onChange: (c: string[]) => void;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<"reorder" | "more">("reorder");
  const [q, setQ] = useState("");
  const needle = q.trim().toLowerCase();
  const valid = new Set(registry.map((c) => c.key));
  const label = (k: string) => registry.find((c) => c.key === k)?.label ?? k;

  return (
    <Drawer
      title="Customise"
      subtitle="Choose the columns this report shows. Your choice is kept in this browser and used for the export."
      onClose={onClose}
      footer={
        <div className="flex items-center gap-2">
          <button onClick={() => onChange([...defaults])} className="text-[12px] text-stone-400 hover:text-stone-200 px-2 py-2">Reset to default</button>
          <div className="flex-1" />
          <button onClick={onClose} className="text-[13px] font-semibold bg-stone-800 text-stone-100 rounded-lg px-4 py-2 hover:bg-stone-700">Done</button>
        </div>
      }
    >
      <div className="text-[12px] font-semibold text-stone-300 mb-2">Columns</div>
      <div className="flex border-b border-stone-800 mb-3">
        {([["reorder", "Reorder"], ["more", "More columns"]] as const).map(([k, text]) => (
          <button key={k} onClick={() => setTab(k)} className={`px-3 py-2 text-[13px] border-b-2 -mb-px ${tab === k ? "border-teal-500 text-white font-medium" : "border-transparent text-stone-500 hover:text-stone-300"}`}>{text}</button>
        ))}
      </div>

      {tab === "reorder" ? (
        <ul className="space-y-1.5">
          {columns.map((k, i) => (
            <li key={k} className="flex items-center gap-1 rounded-lg bg-stone-950 border border-stone-800 px-3 py-1.5">
              <span className="flex-1 text-[13px] text-stone-200">{label(k)}</span>
              <button disabled={i === 0} onClick={() => onChange(moveColumnKey(columns, k, -1))} title="Move up" className="p-1 text-stone-400 hover:text-white disabled:opacity-25"><ArrowUp size={14} /></button>
              <button disabled={i === columns.length - 1} onClick={() => onChange(moveColumnKey(columns, k, 1))} title="Move down" className="p-1 text-stone-400 hover:text-white disabled:opacity-25"><ArrowDown size={14} /></button>
              <button disabled={columns.length <= 1} onClick={() => onChange(removeColumnKey(columns, k))} title="Remove column" className="p-1 text-stone-400 hover:text-rose-400 disabled:opacity-25"><X size={14} /></button>
            </li>
          ))}
        </ul>
      ) : (
        <div>
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search columns…" className={`${controlCompactIcon} w-full mb-3`} />
          {groups.map((group) => {
            const defs = registry.filter((c) => c.group === group && (!needle || c.label.toLowerCase().includes(needle)));
            if (!defs.length) return null;
            return (
              <div key={group} className="mb-3">
                <div className="text-[11px] uppercase tracking-wider text-stone-500 mb-1.5">{group}</div>
                {defs.map((c) => {
                  const on = columns.includes(c.key);
                  return (
                    <label key={c.key} className="flex items-center gap-2 py-1 text-[13px] text-stone-200 cursor-pointer">
                      <input type="checkbox" checked={on} disabled={on && columns.length <= 1}
                        onChange={() => onChange(on ? removeColumnKey(columns, c.key) : addColumnKey(columns, c.key, valid))}
                        className="accent-emerald-600" />
                      {c.label}
                    </label>
                  );
                })}
              </div>
            );
          })}
        </div>
      )}
    </Drawer>
  );
}
