"use client";

/**
 * What makes a list row something you can work from, not only read: the whole row opens the record, the likely next step is
 * a named button, and everything else is in one menu where each action has its name (never a line of unlabelled icons).
 *
 *   <tr className={`${listRow()} cursor-pointer`} onClick={e => openRow(e, () => setOpen(r.id))}>
 *     <td><RowOpen onOpen={() => setOpen(r.id)}>{r.no}</RowOpen></td>   // the same action for the keyboard
 *     <td><RowMenu label={r.no} items={[…]} /></td>
 */

import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { MoreHorizontal } from "lucide-react";
import { ListSearch } from "@/components/list-chrome";

/** Opens a row from a click anywhere on it, except on a control inside it or while text is being selected. */
export function openRow(e: MouseEvent, open: () => void) {
  if ((e.target as HTMLElement).closest("a,button,input,label,select,textarea,[role=menu]")) return;
  if (window.getSelection()?.toString()) return;
  open();
}

export function RowOpen({ onOpen, children }: { onOpen: () => void; children: ReactNode }) {
  return <button type="button" onClick={onOpen} className="font-mono text-[12px] text-stone-100 hover:text-sky-400 hover:underline text-left whitespace-nowrap">{children}</button>;
}

export type RowAction = { label: string; icon?: any; danger?: boolean; href?: string; onClick?: () => void };

const MENU_WIDTH = 224;
const ITEM_HEIGHT = 34;
const GAP = 4;

export function RowMenu({ label, items }: { label: string; items: (RowAction | false | null | undefined)[] }) {
  const actions = items.filter(Boolean) as RowAction[];
  const [at, setAt] = useState<{ top: number; left: number } | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const isOpen = at !== null;

  useEffect(() => {
    if (!isOpen) return;
    menu.current?.querySelector<HTMLElement>("[role=menuitem]")?.focus();
    const close = () => setAt(null);
    const outside = (e: Event) => { if (!menu.current?.contains(e.target as Node) && !button.current?.contains(e.target as Node)) close(); };
    document.addEventListener("mousedown", outside);
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    return () => { document.removeEventListener("mousedown", outside); window.removeEventListener("scroll", close, true); window.removeEventListener("resize", close); };
  }, [isOpen]);

  if (actions.length === 0) return null;

  function toggle() {
    if (isOpen) { setAt(null); return; }
    const r = button.current!.getBoundingClientRect();
    const height = actions.length * ITEM_HEIGHT + 2 * GAP;
    const below = r.bottom + GAP;
    setAt({ top: below + height > window.innerHeight ? Math.max(GAP, r.top - height - GAP) : below, left: Math.max(GAP, r.right - MENU_WIDTH) });
  }
  function onKeyDown(e: React.KeyboardEvent) {
    if (e.key === "Escape") { e.stopPropagation(); setAt(null); button.current?.focus(); return; }
    if (e.key === "Tab") { setAt(null); return; }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const all = [...(menu.current?.querySelectorAll<HTMLElement>("[role=menuitem]") ?? [])];
    const i = all.indexOf(document.activeElement as HTMLElement);
    all[(i + (e.key === "ArrowDown" ? 1 : -1) + all.length) % all.length]?.focus();
  }

  return (
    <span className="inline-block">
      <button ref={button} type="button" onClick={toggle} aria-haspopup="menu" aria-expanded={isOpen} aria-label={`More actions for ${label}`} title="More actions"
        className={`p-1.5 rounded-md hover:bg-stone-800 hover:text-stone-100 ${isOpen ? "bg-stone-800 text-stone-100" : "text-stone-400"}`}>
        <MoreHorizontal size={16} />
      </button>
      {at && (
        <div ref={menu} role="menu" aria-label={`Actions for ${label}`} onKeyDown={onKeyDown} style={{ top: at.top, left: at.left, width: MENU_WIDTH }}
          className="fixed z-50 rounded-lg border border-stone-700 bg-stone-900 shadow-2xl py-1 text-left">
          {actions.map(a => {
            const cls = `flex w-full items-center gap-2.5 px-3 h-[34px] text-[13px] hover:bg-stone-800 focus:bg-stone-800 focus:outline-none ${a.danger ? "text-rose-400" : "text-stone-200"}`;
            const body = <>{a.icon ? <a.icon size={14} className="shrink-0" /> : null}<span className="truncate">{a.label}</span></>;
            return a.href
              ? <a key={a.label} role="menuitem" tabIndex={-1} href={a.href} target={a.href.startsWith("/print") ? "_blank" : undefined} rel="noopener noreferrer" onClick={() => setAt(null)} className={cls}>{body}</a>
              : <button key={a.label} type="button" role="menuitem" tabIndex={-1} onClick={() => { setAt(null); a.onClick?.(); }} className={cls}>{body}</button>;
          })}
        </div>
      )}
    </span>
  );
}

/** Which records the list shows, with how many are in each. */
export function StatusTabs<K extends string>({ tabs, value, onChange, label }: {
  tabs: { key: K; label: string; count: number }[]; value: NoInfer<K>; onChange: (k: NoInfer<K>) => void; label: string;
}) {
  return (
    <div role="group" aria-label={label} className="flex items-center gap-1 flex-wrap">
      {tabs.map(t => (
        <button key={t.key} type="button" aria-pressed={t.key === value} onClick={() => onChange(t.key)}
          className={`h-8 px-3 rounded-md text-[12px] ring-1 transition-colors ${t.key === value ? "ring-stone-600 bg-stone-700 text-stone-100 font-medium" : "ring-transparent text-stone-400 hover:bg-stone-800 hover:text-stone-200"}`}>
          {t.label} <span className="tabular-nums text-stone-400">{t.count}</span>
        </button>
      ))}
    </div>
  );
}

/** The bar above a list: which records, and a search. */
export function ListFilterBar<K extends string>({ tabs, value, onChange, label, q, onSearch, placeholder }: {
  tabs: { key: K; label: string; count: number }[]; value: NoInfer<K>; onChange: (k: NoInfer<K>) => void; label: string;
  q: string; onSearch: (q: string) => void; placeholder: string;
}) {
  return (
    <div className="flex items-center justify-between gap-3 px-4 py-2 border-b border-stone-800 bg-stone-950 shrink-0 flex-wrap">
      <StatusTabs label={label} tabs={tabs} value={value} onChange={onChange} />
      <ListSearch value={q} onChange={onSearch} placeholder={placeholder} />
    </div>
  );
}
