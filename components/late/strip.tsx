"use client";

/** One line about dates at risk, for the pages a manager and a planner start their day on. Says nothing while it loads or cannot know. */

import Link from "next/link";
import { useEffect, useState } from "react";
import { AlarmClock, ArrowRight, CheckCircle2 } from "lucide-react";
import { lateUrl, type LateData } from "@/components/late/page";
import { headline } from "@/lib/dyeing/late";

export function LateStrip() {
  const [d, setD] = useState<LateData | null>(null);
  useEffect(() => {
    let live = true;
    fetch(lateUrl()).then(r => (r.ok ? r.json() : null)).then(x => { if (live && x?.jobs) setD(x); }).catch(() => {});
    return () => { live = false; };
  }, []);
  if (!d || !d.jobs.length) return null;
  const bad = d.jobs.filter(j => j.status === "will" || j.status === "late"), saves = bad.filter(j => j.fixes.some(f => f.saves)).length;
  return (
    <Link href="/supply-chain/late" className={`flex flex-wrap items-center gap-3 rounded-lg border px-4 py-3 text-[13px] hover:bg-stone-800 ${bad.length ? "border-rose-500" : "border-stone-800"}`}>
      {bad.length ? <AlarmClock size={18} className="text-rose-400" /> : d.jobs.some(j => j.status === "tight") ? <AlarmClock size={18} className="text-amber-400" /> : <CheckCircle2 size={18} className="text-emerald-400" />}
      <span className="flex-1 min-w-[12rem]"><b className="text-stone-100">{headline(d.jobs)}.</b>{saves > 0 && <span className="text-stone-300"> {saves === 1 ? "One can" : `${saves} can`} still be saved.</span>}</span>
      <span className="inline-flex items-center gap-1 font-semibold text-sky-400">Dates at risk <ArrowRight size={14} /></span>
    </Link>
  );
}
