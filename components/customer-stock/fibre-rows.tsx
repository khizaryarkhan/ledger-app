"use client";

/** Fibre and share, row by row: the same picks for a material's record and for what the lab found. */

import type { ReactNode } from "react";
import { Plus, X } from "lucide-react";
import { SelectField, controlInset } from "@/components/form-kit";
import { FIBRE_ALIASES, QUICK_BLENDS } from "@/lib/dyeing/material-spec";

export type FibreRow = { fibre: string; pct: string };
const textBtn = "inline-flex items-center gap-1 text-[12px] font-medium text-emerald-400 hover:text-emerald-300";

/** `blends` off: the caller offers the common blends itself. */
export function FibreRows({ rows, list, onChange, blends = true, children }: { rows: FibreRow[]; list: string[]; onChange: (rows: FibreRow[]) => void; blends?: boolean; children?: ReactNode }) {
  const set = (i: number, patch: Partial<FibreRow>) => onChange(rows.map((r, x) => (x === i ? { ...r, ...patch } : r)));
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
          <input type="number" step="0.1" aria-label="Percent" placeholder="%" className={`${controlInset} !w-24`} value={r.pct} onChange={e => set(i, { pct: e.target.value })} />
          <button type="button" aria-label="Remove fibre" onClick={() => onChange(rows.filter((_, x) => x !== i))} className="h-9 w-8 flex items-center justify-center text-stone-500 hover:text-rose-400"><X size={13} /></button>
        </div>
      ))}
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
