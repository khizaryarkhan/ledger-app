"use client";

/** A job's path from received to invoiced, and the one thing to do next. */

import { Check, Ban } from "lucide-react";
import { useJob } from "@/components/use-job";
import { Button } from "@/components/ui";
import { dutyOfNext, whoHolds } from "@/lib/dyeing/job-duties";
import type { JobFlow, JobNext, StepState } from "@/lib/dyeing/job-flow";

const DOT: Record<StepState, string> = {
  done: "bg-emerald-600 border-emerald-600 text-white",
  current: "bg-stone-950 border-primary-ink text-primary-ink",
  stopped: "bg-rose-600 border-rose-600 text-white",
  todo: "bg-stone-950 border-stone-700 text-stone-500",
};
const TEXT: Record<StepState, string> = { done: "text-stone-300", current: "text-stone-100 font-semibold", stopped: "text-rose-400 font-semibold", todo: "text-stone-500" };
const SAY: Record<StepState, string> = { done: "done", current: "now", stopped: "stopped", todo: "not yet" };

export function JobProgress({ flow, onAct }: { flow: JobFlow; onAct: (next: JobNext) => void }) {
  const { may } = useJob();
  return (
    <section aria-label="Progress" className="rounded-lg border border-stone-800 bg-card">
      <ol className="flex overflow-x-auto px-4 pt-4 pb-3">
        {flow.steps.map((s, i) => (
          <li key={s.key} aria-current={s.state === "current" || s.state === "stopped" ? "step" : undefined} className="relative flex-1 min-w-[92px] text-center">
            {i > 0 && <span aria-hidden className={`absolute top-3 right-1/2 w-full h-0.5 -z-0 ${s.state === "todo" ? "bg-stone-800" : "bg-emerald-600"}`} />}
            <span className={`relative z-[1] mx-auto flex h-6 w-6 items-center justify-center rounded-full border-2 text-[11px] font-semibold ${DOT[s.state]}`}>
              {s.state === "done" ? <Check size={13} /> : s.state === "stopped" ? <Ban size={12} /> : i + 1}
            </span>
            <p className={`mt-1.5 text-[12px] ${TEXT[s.state]}`}>{s.label}<span className="sr-only">, {SAY[s.state]}</span></p>
            <p className="text-[11px] text-stone-500">{s.note ?? "\u00a0"}</p>
          </li>
        ))}
      </ol>
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-stone-800 px-4 py-3">
        <div className="min-w-0">
          {flow.stops.map(s => <p key={s} className="text-[13px] text-rose-400">{s}</p>)}
          {flow.next
            ? <><p className="text-[15px] font-semibold text-stone-100">Next: {flow.next.label.charAt(0).toLowerCase() + flow.next.label.slice(1)}</p><p className="text-[13px] text-stone-400">{flow.next.detail}</p></>
            : <p className="text-[15px] font-semibold text-stone-100">Delivered, with nothing left to bill.</p>}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {flow.also.filter(a => may(...dutyOfNext(a, flow.stage))).map(a => <Button key={a.action} variant="ghost" title={a.detail} onClick={() => onAct(a)}>{a.label}</Button>)}
          {flow.next && (may(...dutyOfNext(flow.next, flow.stage)) ? <Button onClick={() => onAct(flow.next!)}>{flow.next.label}</Button>
            : <span className="text-[13px] text-stone-400">Waiting for: {whoHolds(...dutyOfNext(flow.next, flow.stage))}</span>)}
        </div>
      </div>
    </section>
  );
}
