"use client";

/** The pieces the sample page is laid out with: its steps, a card with a heading that can be seen, and one fact. */

import type { ReactNode } from "react";
import { Check, type LucideIcon } from "lucide-react";
import { t } from "@/components/form-kit";
import type { sampleSteps } from "@/lib/dyeing/samples";

export const linkButton = "inline-flex items-center gap-1.5 h-7 px-2.5 rounded-md text-[12px] font-semibold ring-1 ring-stone-700 bg-stone-800 text-stone-200 hover:text-stone-100";

export function Steps({ steps }: { steps: ReturnType<typeof sampleSteps> }) {
  return (
    <ol className="flex flex-wrap items-center gap-x-2 gap-y-2 text-[12px]">
      {steps.map((s, i) => (
        <li key={s.label} aria-current={s.state === "now" ? "step" : undefined} className="flex items-center gap-2">
          {i > 0 && <span aria-hidden className={`hidden sm:block h-px w-6 ${s.state === "later" ? "bg-stone-700" : "bg-emerald-500"}`} />}
          <span aria-hidden className={`grid h-5 w-5 shrink-0 place-items-center rounded-full text-[11px] font-semibold ${
            s.state === "done" ? "bg-emerald-500 text-white" : s.state === "now" ? "ring-2 ring-emerald-500 text-stone-100" : "ring-1 ring-stone-700 text-stone-400"}`}>
            {s.state === "done" ? <Check size={12} /> : i + 1}
          </span>
          <span className={s.state === "now" ? "font-semibold text-stone-100" : "text-stone-400"}>{s.label}{s.state === "done" && <span className="sr-only"> (done)</span>}</span>
        </li>
      ))}
    </ol>
  );
}

export function Card({ icon: Icon, title, desc, right, children }: { icon: LucideIcon; title: string; desc?: string; right?: ReactNode; children: ReactNode }) {
  return (
    <section className="rounded-lg border border-stone-800 overflow-hidden">
      <header className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-stone-800 bg-stone-950 px-4 py-2.5">
        <Icon size={16} aria-hidden className="shrink-0 text-stone-400" />
        <div className="min-w-0 flex-1">
          <h3 className={t.heading}>{title}</h3>
          {desc && <p className={t.secondary}>{desc}</p>}
        </div>
        {right}
      </header>
      <div className="space-y-4 p-4">{children}</div>
    </section>
  );
}

export function Facts({ children }: { children: ReactNode }) {
  return <dl className="grid grid-cols-2 sm:grid-cols-3 gap-x-4 gap-y-3 text-[13px]">{children}</dl>;
}

/** Nothing is drawn for a fact nobody gave: a page of dashes hides the ones that matter. */
export function Fact({ label, children }: { label: string; children: ReactNode }) {
  if (children === null || children === undefined || children === false || children === "") return null;
  return <div><dt className="text-[12px] text-stone-400">{label}</dt><dd className="text-stone-100 break-words">{children}</dd></div>;
}
