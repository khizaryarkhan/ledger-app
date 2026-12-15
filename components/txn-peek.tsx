"use client";

// The panel QBO opens when you click a transaction row: a summary beside the
// list, not a page change. The list stays visible behind it, Close puts you
// exactly where you were, and the full form is one button away. Built on the
// shared Drawer so it behaves like every other side panel in the app.

import type { ReactNode } from "react";
import Link from "next/link";
import { Drawer } from "@/components/form-kit";

export interface PeekField {
  label: string;
  value: ReactNode;
}

export interface PeekAction {
  label: string;
  href: string;
}

/** Row clicks that landed on a link, button or form control belong to that
 *  control, not to the row. */
export function isRowClickOnControl(target: EventTarget | null): boolean {
  return target instanceof Element && !!target.closest("a, button, input, select, textarea, label");
}

export function TxnPeek({
  title, status, headline, headlineLabel, fields, actions, onClose,
}: {
  title: string;
  status?: ReactNode;
  headline?: ReactNode;
  headlineLabel?: string;
  fields: PeekField[];
  /** First action is the primary one (the full form); the rest are secondary. */
  actions: PeekAction[];
  onClose: () => void;
}) {
  const [primary, ...rest] = actions;
  return (
    <Drawer
      title={title}
      subtitle={status}
      onClose={onClose}
      footer={
        <div className="flex items-center justify-end gap-2">
          {rest.map((a) => (
            <Link key={a.label} href={a.href}
              className="h-8 px-3 inline-flex items-center text-[12px] rounded-md ring-1 ring-stone-700 bg-stone-800 text-stone-300 hover:text-stone-100">
              {a.label}
            </Link>
          ))}
          {primary && (
            <Link href={primary.href}
              className="h-8 px-3 inline-flex items-center text-[12px] font-medium rounded-md bg-emerald-600 text-white hover:bg-emerald-500">
              {primary.label}
            </Link>
          )}
        </div>
      }
    >
      {headline != null && (
        <div className="mb-4">
          {headlineLabel && <div className="text-[12px] text-stone-400">{headlineLabel}</div>}
          <div className="text-[15px] font-semibold text-white tabular-nums">{headline}</div>
        </div>
      )}
      <dl className="divide-y divide-stone-800">
        {fields.map((f) => (
          <div key={f.label} className="py-2.5 flex items-start justify-between gap-4">
            <dt className="text-[12px] text-stone-400">{f.label}</dt>
            <dd className="text-[13px] text-stone-200 text-right min-w-0 break-words">{f.value}</dd>
          </div>
        ))}
      </dl>
    </Drawer>
  );
}
