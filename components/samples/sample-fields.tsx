"use client";

/** Small choices on the sample form: one of a few, any of several, and a tick with its own words. */

import { useState, type ReactNode } from "react";
import { Field, SelectField, controlInset } from "@/components/form-kit";
import { TOLERANCES, isUsualTolerance, toleranceText } from "@/lib/dyeing/sample-request";

const chip = (on: boolean) => `inline-flex items-center gap-1.5 min-h-8 rounded-md px-2.5 py-1 text-[12px] font-medium ring-1 ${on ? "ring-emerald-500 bg-emerald-500/10 text-stone-100" : "ring-stone-700 bg-stone-800 text-stone-300 hover:text-stone-100"}`;

export function Several({ label, options, value, onChange }: { label: string; options: readonly { value: string; label: string }[]; value: string[]; onChange: (v: string[]) => void }) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-1.5">
      {options.map(o => { const on = value.includes(o.value); return <button key={o.value} type="button" aria-pressed={on} className={chip(on)} onClick={() => onChange(on ? value.filter(v => v !== o.value) : [...value, o.value])}>{o.label}</button>; })}
    </div>
  );
}

export function OneOf<T extends string>({ label, options, value, onChange }: { label: string; options: readonly { value: T; label: string; detail: string }[]; value: T; onChange: (v: T) => void }) {
  return (
    <div role="group" aria-label={label} className="grid grid-cols-1 sm:grid-cols-3 gap-2">
      {options.map(o => (
        <button key={o.value} type="button" aria-pressed={value === o.value} onClick={() => onChange(o.value)}
          className={`rounded-lg px-3 py-2 text-left ring-1 ${value === o.value ? "ring-emerald-500 bg-stone-800" : "ring-stone-700 hover:bg-stone-800"}`}>
          <span className="block text-[13px] font-semibold text-stone-100">{o.label}</span><span className="block text-[12px] text-stone-400">{o.detail}</span>
        </button>
      ))}
    </div>
  );
}

const OTHER = "other";
/** How far from the standard the buyer accepts: the usual limits with what each means, or a figure of their own. */
export function ToleranceField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const [own, setOwn] = useState(false);   // stays on while a figure is typed, so "1" on the way to "1.1" does not jump back to the list
  const other = own || (value !== "" && !isUsualTolerance(value));
  return (
    <Field label="Buyer's tolerance (dE)" hint="Only if the buyer gives one. Smaller is stricter. Measured as dE CMC 2:1.">
      <SelectField inset aria-label="Buyer's tolerance" value={other ? OTHER : value === "" ? "" : String(Number(value))} onChange={e => { const o = e.target.value === OTHER; setOwn(o); onChange(o ? "" : e.target.value); }}>
        <option value="">Not stated</option>
        {TOLERANCES.map(x => <option key={x.value} value={x.value}>{toleranceText(x.value)}: {x.meaning}</option>)}
        <option value={OTHER}>Other figure…</option>
      </SelectField>
      {other && <input autoFocus={own} inputMode="decimal" aria-label="Buyer's tolerance, other figure" placeholder="For example 1.1" className={`${controlInset} mt-2`} value={value} onChange={e => { setOwn(true); onChange(e.target.value); }} />}
    </Field>
  );
}

export function Tick({ checked, disabled, onChange, children }: { checked: boolean; disabled?: boolean; onChange: (v: boolean) => void; children: ReactNode }) {
  return <label className="flex items-center gap-2 text-[13px] text-stone-300"><input type="checkbox" checked={checked} disabled={disabled} onChange={e => onChange(e.target.checked)} /> {children}</label>;
}
