"use client";

/** Tick one or more dye processes. "Wash only" stands alone. Used at receiving, on a new dye lot and on the lot page. */

import { PROCESSES } from "@/lib/dyeing/receiving";

export function ProcessPicker({ value, onChange, disabled, usual }: {
  value: string[]; onChange: (v: string[]) => void; disabled?: boolean;
  /** How these fibres are usually dyed: offered while nothing is chosen, never filled in by itself. */
  usual?: string[] | null;
}) {
  const toggle = (p: string, on: boolean) => {
    if (!on) return onChange(value.filter(x => x !== p));
    onChange(p === "Wash only" ? [p] : [...value.filter(x => x !== "Wash only"), p]);
  };
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-stone-300">
      {PROCESSES.map(p => (
        <label key={p} className="flex items-center gap-1.5">
          <input type="checkbox" checked={value.includes(p)} disabled={disabled} onChange={e => toggle(p, e.target.checked)} />{p}
        </label>
      ))}
      {!disabled && !value.length && !!usual?.length && <button type="button" className="text-sky-400 hover:underline" onClick={() => onChange(usual)}>Use the usual: {usual.join(" and ")}</button>}
    </div>
  );
}
