"use client";

/** Fibre and share, row by row: the same picks for a material's record and for what the lab found. */

import { useRef, type ReactNode } from "react";
import { Plus, X } from "lucide-react";
import { SelectField, controlInset } from "@/components/form-kit";
import { FIBRE_ALIASES, QUICK_BLENDS, withElastane } from "@/lib/dyeing/material-spec";

export type FibreRow = { fibre: string; pct: string };
const textBtn = "inline-flex items-center gap-1 text-[12px] font-medium text-emerald-400 hover:text-emerald-300";

/**
 * `blends` off: the caller offers the common blends itself. `adjust`: the largest fibre makes room for elastane. Only for describing a fabric,
 * never for what the lab measured.
 */
export function FibreRows({ rows, list, onChange, blends = true, adjust = false, children }: { rows: FibreRow[]; list: string[]; onChange: (rows: FibreRow[]) => void; blends?: boolean; adjust?: boolean; children?: ReactNode }) {
  const set = (i: number, patch: Partial<FibreRow>) => onChange(rows.map((r, x) => (x === i ? { ...r, ...patch } : r)));
  const edit = useRef<{ from: FibreRow[]; sent: FibreRow[] } | null>(null);   // the rows when this elastane edit began; any other change to them starts again
  const setPct = (i: number, pct: string) => {
    if (!adjust || rows[i].fibre !== "Elastane") return set(i, { pct });
    const from = edit.current?.sent === rows ? edit.current.from : rows, sent = withElastane(from, pct);
    edit.current = { from, sent };
    onChange(sent);
  };
  const waiting = adjust && rows.length > 1 && rows.every(r => (r.fibre === "Elastane") === (r.pct === ""));
  return (
    <div className="space-y-2">
      {rows.map((r, i) => (
        <div key={i} className="flex items-center gap-2">
          <div className="flex-1">
            <SelectField inset aria-label="Fibre" value={r.fibre} onChange={e => set(i, { fibre: e.target.value })}>
              <option value="">Select…</option>
              {list.map(v => <option key={v} value={v}>{v}{FIBRE_ALIASES[v] ? ` (${FIBRE_ALIASES[v].join(", ")})` : ""}</option>)}
            </SelectField>
          </div>
          <input type="number" step="0.1" aria-label="Percent" placeholder="%" className={`${controlInset} !w-24`} value={r.pct} onChange={e => setPct(i, e.target.value)} />
          <button type="button" aria-label="Remove fibre" onClick={() => onChange(adjust && r.fibre === "Elastane" ? withElastane(rows, null) : rows.filter((_, x) => x !== i))} className="h-9 w-8 flex items-center justify-center text-stone-500 hover:text-rose-400"><X size={13} /></button>
        </div>
      ))}
      {waiting && <p className="text-[12px] text-stone-400">Type the share of elastane. The largest fibre adjusts to keep the total at 100.</p>}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <button type="button" className={textBtn} onClick={() => onChange([...rows, { fibre: "", pct: "" }])}><Plus size={13} /> Add fibre</button>
        {blends && QUICK_BLENDS.map(b => (
          <button key={b.label} type="button" className={textBtn} onClick={() => onChange(b.fibres.map(f => ({ fibre: f.fibre, pct: String(f.pct) })))}>{b.label}</button>
        ))}
        {children}
      </div>
    </div>
  );
}
