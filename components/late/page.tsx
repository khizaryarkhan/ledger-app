"use client";

/** Dates at risk: jobs that will miss their date while there is still time, why, and one press for what would save them. */

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { ArrowRight, CheckCircle2, Loader2, RefreshCw } from "lucide-react";
import { Button, Toast } from "@/components/ui";
import { ListPage, ListPageHeader } from "@/components/list-view";
import { ShadeDot } from "@/components/shade-name";
import { useJob } from "@/components/use-job";
import { MorningMessage } from "@/components/late/morning-message";
import { DaysAfter } from "@/components/late/days-after";
import { askConfirm } from "@/lib/dialogs";
import { fmt, localToday } from "@/lib/format";
import { headline, type Fix, type Forecast } from "@/lib/dyeing/late";
import { sayDay } from "@/lib/dyeing/morning";
import type { LateForecast } from "@/lib/dyeing/late-server";

export type LateData = LateForecast & { message: { hour: number; timeZone: string } | null; canAct: boolean; canSet: boolean };
export const lateUrl = () => `/api/production/late?today=${localToday()}&tz=${new Date().getTimezoneOffset()}`;

export function DatesAtRisk() {
  const { may } = useJob();
  const [data, setData] = useState<LateData | null>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState("");
  const [toast, setToast] = useState<{ message: string; type: string } | null>(null);

  const load = useCallback(async () => {
    const r = await fetch(lateUrl()).catch(() => null), d = await r?.json().catch(() => null);
    if (!r?.ok || !d?.jobs) { setErr(d?.error || "Could not work out the dates."); return null; }
    setErr(""); setData(d);
    return d as LateData;
  }, []);
  useEffect(() => { load(); }, [load]);

  async function apply(j: Forecast, f: Fix) {
    if (!(await askConfirm(`${f.text}\n\nThis changes the batch schedule.`))) return;
    setBusy(j.key);
    const r = await fetch("/api/production/late", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key: j.key, moves: f.moves, today: localToday(), tz: new Date().getTimezoneOffset() }) }).catch(() => null);
    const d = await r?.json().catch(() => null), after = await load();
    setBusy("");
    if (!r?.ok) return setToast({ message: d?.error || "Nothing was changed. Try again.", type: "error" });
    const now = after?.jobs.find(x => x.key === j.key);
    setToast({ message: `Schedule changed. ${j.name}${now?.ready ? ` will be ready on ${sayDay(now.ready)}` : ""}.`, type: "success" });
  }

  const bad = data?.jobs.filter(j => j.status === "will" || j.status === "late") ?? [], tight = data?.jobs.filter(j => j.status === "tight") ?? [], fine = (data?.jobs.length ?? 0) - bad.length - tight.length;
  return (
    <ListPage>
      <ListPageHeader title="Dates at risk" subtitle="Your plan, played forward from today: which jobs will miss their date, and what would save them.">
        {data?.canAct && <MorningMessage message={data.message} onChanged={(message, text) => { setData(d => (d ? { ...d, message } : d)); setToast({ message: text, type: "success" }); }} />}
        <button type="button" onClick={() => { setData(null); load(); }} title="Refresh" className="p-2 rounded-lg hover:bg-stone-800 text-stone-500"><RefreshCw size={15} /></button>
      </ListPageHeader>
      <div className="flex-1 overflow-y-auto px-6 py-4">
        <div className="mx-auto max-w-[1000px] space-y-6">
          {!data ? (err ? <p role="alert" className="text-[13px] text-rose-400">{err}</p> : <p className="flex items-center gap-2 text-[13px] text-stone-500"><Loader2 size={15} className="animate-spin" /> Playing the plan forward…</p>) : (
            <>
              {err && <p role="alert" className="text-[13px] text-rose-400">{err}</p>}
              <div>
                <p className={`flex items-center gap-2 text-[20px] font-semibold ${bad.length || tight.length || !data.jobs.length ? "text-stone-100" : "text-emerald-400"}`}>{!bad.length && !tight.length && data.jobs.length > 0 && <CheckCircle2 size={20} />}{headline(data.jobs)}.</p>
                <p className="text-[13px] text-stone-400">{[bad.length + tight.length > 0 && fine > 0 && `${fine} more on time`, data.noDate > 0 && `${data.noDate} with no date, so not counted`].filter(Boolean).join(" · ")}</p>
                {data.noHours && <p className="mt-1 text-[13px] text-amber-400">Your machines have no working hours or hours per batch, so every day looks free and queues are not counted. <Link className="underline" href="/supply-chain/work-centres">Set them under Machines</Link>.</p>}
                <DaysAfter pace={data.pace} set={data.daysAfterDyeing} canSet={data.canSet} onSaved={text => { load(); setToast({ message: text, type: "success" }); }} />
              </div>
              {bad.length > 0 && <ul className="space-y-3">{bad.map(j => <Card key={j.key} j={j} busy={busy === j.key} locked={!!busy} canPlan={data.canAct && may("plan")} onApply={f => apply(j, f)} />)}</ul>}
              {tight.length > 0 && (
                <section>
                  <h2 className="mb-2 text-[15px] font-semibold text-stone-100">No day to spare</h2>
                  <ul className="divide-y divide-stone-800 rounded-lg border border-stone-800">{tight.map(j => (
                    <li key={j.key} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2.5 text-[13px]">
                      <ShadeDot colour={j.colour} depth={j.depth} size={16} />
                      <Link href={j.href} className="font-semibold text-stone-100 hover:underline">{j.name} · {j.shade}</Link>
                      <span className="flex-1 min-w-[10rem] text-stone-400">{j.customer}. {j.causes[0]}</span>
                      <span className="text-amber-400 tabular-nums">due {sayDay(j.due)}</span>
                    </li>
                  ))}</ul>
                </section>
              )}
            </>
          )}
        </div>
      </div>
      <Toast toast={toast} onClose={() => setToast(null)} />
    </ListPage>
  );
}

function Card({ j, busy, locked, canPlan, onApply }: { j: Forecast; busy: boolean; locked: boolean; canPlan: boolean; onApply: (f: Fix) => void }) {
  const saved = j.fixes.some(f => f.saves);
  return (
    <li className="rounded-lg border border-stone-800 px-4 py-3">
      <div className="flex flex-wrap items-start gap-3">
        <ShadeDot colour={j.colour} depth={j.depth} size={26} />
        <div className="flex-1 min-w-[12rem]">
          <Link href={j.href} className="text-[15px] font-semibold text-stone-100 hover:underline">{j.name} · {j.shade}</Link>
          <p className="text-[12px] text-stone-400">{j.customer} · {fmt.weight(j.kg)} kg</p>
        </div>
        <div className="text-[13px] tabular-nums">
          <p className="flex items-center gap-1.5 text-stone-300">Due {sayDay(j.due)} <ArrowRight size={13} aria-label="will be ready" /> <b className="text-rose-400">{j.ready ? sayDay(j.ready) : "no day in sight"}</b></p>
          {j.daysOver > 0 && <p className="text-right text-[12px] text-rose-400">{j.daysOver} day{j.daysOver === 1 ? "" : "s"} late</p>}
        </div>
      </div>
      {j.causes.length > 0 && <div className="mt-2 text-[13px] text-stone-300"><span className="font-semibold text-stone-100">Why: </span>{j.causes.join(" ")}</div>}
      <ul className="mt-2 space-y-2">
        {j.fixes.map((f, i) => (
          <li key={i} className={`flex flex-wrap items-center gap-3 rounded-md border px-3 py-2 text-[13px] ${f.saves ? "border-emerald-500" : "border-stone-800"}`}>
            <span className="flex-1 min-w-[14rem] text-stone-200"><span className={`font-semibold ${f.saves ? "text-emerald-400" : "text-stone-100"}`}>{f.saves ? "Saves it: " : f.moves.length ? "Helps: " : saved ? "Also: " : ""}</span>{f.text}{f.ready && f.moves.length > 0 && <span className="text-stone-400"> Ready {sayDay(f.ready)}.</span>}</span>
            {f.moves.length > 0 ? canPlan && <Button size="sm" variant={f.saves ? "primary" : "secondary"} disabled={locked} onClick={() => onApply(f)}>{busy ? "Moving…" : f.kind === "swap" ? "Change places" : "Move it"}</Button>
              : f.href && <Link href={f.href} className="text-sky-400 hover:underline">Open</Link>}
          </li>
        ))}
      </ul>
    </li>
  );
}
