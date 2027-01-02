"use client";

/** A button of the bar above a list, with the menu that opens under it. The same look as the Collections Board's. */

import { useEffect, useRef, useState, type ReactNode } from "react";
import { Check, ChevronDown } from "lucide-react";

export const barBtn = "flex items-center gap-1.5 h-8 text-[12px] font-medium rounded-md px-2.5 border border-stone-700 text-stone-300 hover:bg-stone-800 hover:text-stone-100 transition-colors disabled:opacity-50";

export function BarMenu({ label, icon: Icon, mark, children }: { label: string; icon: any; /** Something in it is switched on. */ mark?: boolean; children: (close: () => void) => ReactNode }) {
  const [open, setOpen] = useState(false), box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (e: Event) => { if (!box.current?.contains(e.target as Node)) setOpen(false); }, key = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", outside); document.addEventListener("keydown", key);
    return () => { document.removeEventListener("mousedown", outside); document.removeEventListener("keydown", key); };
  }, [open]);
  return (
    <div ref={box} className="relative">
      <button type="button" aria-expanded={open} onClick={() => setOpen(o => !o)} className={`${barBtn} ${open ? "bg-stone-800 text-stone-100" : ""}`}>
        <Icon size={13} /> {label}{mark && <span className="h-1.5 w-1.5 rounded-full bg-primary" aria-label="in use" />}<ChevronDown size={12} className={`transition-transform ${open ? "rotate-180" : ""}`} />
      </button>
      {open && <div className="absolute right-0 top-full z-30 mt-1 max-h-[70vh] w-64 overflow-y-auto rounded-lg border border-stone-700 bg-stone-900 p-1.5 shadow-2xl">{children(() => setOpen(false))}</div>}
    </div>
  );
}
export const MenuHeading = ({ children }: { children: ReactNode }) => <p className="px-2.5 pb-1 pt-1.5 text-[11px] font-semibold text-stone-400">{children}</p>;
export const MenuLine = () => <div className="my-1 border-t border-stone-800" />;
export function MenuItem({ on, onClick, children }: { /** Ticked or not; leave out for a plain action. */ on?: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" aria-pressed={on} onClick={onClick} className="flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-[12px] text-stone-300 transition-colors hover:bg-stone-800 hover:text-stone-100">
      <span className="min-w-0 flex-1 truncate">{children}</span>{on && <Check size={13} className="text-emerald-400" />}
    </button>
  );
}
