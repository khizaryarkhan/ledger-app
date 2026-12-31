"use client";

/**
 * My Work: what waits for this person, most urgent first, and one button on each line that does the thing. Someone held to one job sees only
 * that job's list; with several jobs, all of them together or one at a time. Whoever runs the place, or has no single job, can go through every list.
 */

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { CheckCircle2, Loader2, RefreshCw } from "lucide-react";
import { Button, Toast } from "@/components/ui";
import { ListPage, ListPageHeader } from "@/components/list-view";
import { SetupCard } from "@/components/dyeing-setup/card";
import { LateStrip } from "@/components/late/strip";
import { ShadeDot } from "@/components/shade-name";
import { useJob } from "@/components/use-job";
import { useData } from "@/components/data-provider";
import { useJobActions } from "@/components/jobs/actions";
import { useOrderActions } from "@/components/customer-orders/actions";
import { LotDrawer, type ShadeOption } from "@/components/dye-lots/lot-drawer";
import { PreflightDrawer } from "@/components/dye-lots/preflight-drawer";
import { FinishingDrawer } from "@/components/dye-lots/finishing-drawer";
import { InvoiceDeliveriesDrawer } from "@/components/customer-stock/invoice-drawer";
import { MessagesDrawer } from "@/components/customer-window/messages-drawer";
import { formatDateShort, localToday } from "@/lib/format";
import { workTasks, type WorkFacts, type WorkTask } from "@/lib/dyeing/my-work";
import { groupWaiting } from "@/lib/dyeing/waiting-groups";
import { WORK_ROLES, jobsLabel, WORK_ROLE_INFO, isWorkRole, type WorkRole } from "@/lib/dyeing/work-roles";
import type { ReceivedLine } from "@/lib/dyeing/dye-lot-server";

type Data = { facts: Omit<WorkFacts, "waiting">; waiting: ReceivedLine[]; shades: ShadeOption[] };
type Open = { kind: "lot"; lines: ReceivedLine[] } | { kind: "start" | "work"; batchId: string } | { kind: "invoice"; deliveryIds: string[] } | { kind: "messages"; partyId: string; orderId: string | null };

const KEY = "my-work-role";
const NO_JOBS: readonly WorkRole[] = [];
const REFRESH_MS = 60_000;
const DATE: Record<WorkTask["state"], string> = { stopped: "text-rose-400 font-semibold", late: "text-rose-400 font-semibold", soon: "text-amber-400", ok: "text-stone-400", none: "text-stone-500" };

export function MyWork() {
  const router = useRouter();
  const { orgSettings, loaded } = useData();
  const { job: locked } = useJob();
  const [others, setOthers] = useState(false);
  const [chosen, setChosen] = useState<WorkRole | null>(null);
  const [data, setData] = useState<Data | null>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<Open | null>(null);
  const [toast, setToast] = useState<{ message: string; type: string } | null>(null);
  const today = localToday();

  const [kept, setKept] = useState<WorkRole | null>(null);
  useEffect(() => {
    const asked = new URLSearchParams(window.location.search).get("role"), last = localStorage.getItem(KEY);
    if (isWorkRole(asked)) setChosen(asked);
    if (isWorkRole(last)) setKept(last);
  }, []);
  // Picked just now, else the person's own job, else the one last used on this device.
  const own = locked ?? orgSettings?.workRoles ?? NO_JOBS;
  // Everything their jobs hold, until one list is picked. Someone held to their jobs can pick only from those.
  const picked = chosen && (!locked || locked.includes(chosen)) ? chosen : null;
  const roles: readonly WorkRole[] = picked ? [picked] : own.length ? own : locked ? NO_JOBS : [kept ?? "manager"];
  // Has a job and is not the manager: the other lists are somebody else's, so they are put away, and closed altogether when access is their job only.
  const hasJob = own.length > 0 && !own.includes("manager");
  const everyList = !locked && (!hasJob || others || (!!picked && !own.includes(picked)));
  const tabs: readonly WorkRole[] = everyList ? WORK_ROLES : own.length > 1 ? own : NO_JOBS;
  const choose = (r: WorkRole) => { setChosen(r); localStorage.setItem(KEY, r); };

  const load = useCallback(async () => {
    setBusy(true);
    try {
      const res = await fetch(`/api/customer-stock/my-work?today=${localToday()}&tz=${new Date().getTimezoneOffset()}`);
      const d = await res.json().catch(() => null);
      if (!res.ok || !d?.facts) throw new Error(d?.error || "Could not load the work list");
      setData(d); setErr("");
    } catch (e) { setErr(e instanceof Error ? e.message : "Could not load the work list"); }
    finally { setBusy(false); }
  }, []);
  // Others are working too: what they finish leaves the list by itself.
  useEffect(() => { load(); const t = setInterval(load, REFRESH_MS); return () => clearInterval(t); }, [load]);

  const changed = (message?: string, type = "success") => { setOpen(null); if (message) setToast({ message, type }); load(); };
  const jobs = useJobActions({ onChanged: m => changed(m) });
  const orders = useOrderActions({ onChanged: changed });

  const groups = useMemo(() => groupWaiting(data?.waiting ?? []), [data]);
  const tasks = useMemo(() => (data ? workTasks({ ...data.facts, waiting: groups }) : []), [data, groups]);
  const mine = tasks.filter(t => roles.includes(t.role));
  const count = (r: WorkRole) => tasks.filter(t => t.role === r).length;
  const urgent = (r: WorkRole) => tasks.some(t => t.role === r && (t.state === "stopped" || t.state === "late"));
  const does = roles.length === 1 ? WORK_ROLE_INFO[roles[0]].does : roles.length ? `Everything waiting for: ${jobsLabel(roles)}.` : "No job is set up for you. Ask an admin.";
  // One list has all its shortcuts; several together, the first of each, so the row stays short.
  const shortcuts = roles.flatMap(r => (roles.length === 1 ? WORK_ROLE_INFO[r].shortcuts : WORK_ROLE_INFO[r].shortcuts.slice(0, 1)));
  const tab = (on: boolean) => `h-9 px-3 rounded-md text-[13px] ring-1 ${on ? "ring-stone-600 bg-stone-700 text-stone-100 font-semibold" : "ring-stone-700 bg-stone-800 text-stone-400 hover:text-stone-200"}`;

  function act(t: WorkTask) {
    const a = t.act;
    if (a.kind === "job") jobs.act(a.job, a.next);
    else if (a.kind === "receive" || a.kind === "labdip") orders.act({ orderId: a.order.orderId, partyId: a.order.partyId, colourId: a.order.id, shadeId: a.order.shadeId, shade: a.order.shade }, a.kind);
    else if (a.kind === "lot") { const g = groups.find(x => x.key === a.group); if (g) setOpen({ kind: "lot", lines: g.lines }); }
    else if (a.kind === "go") router.push(a.href);
    else if (a.kind === "invoice") setOpen({ kind: "invoice", deliveryIds: a.deliveryIds });
    else if (a.kind === "messages") setOpen(a);
    else if (a.kind === "start" || a.kind === "work") setOpen({ kind: a.kind, batchId: a.batchId });
  }

  return (
    <ListPage>
      <ListPageHeader title={roles.every(r => own.includes(r)) ? "My work" : `Work for: ${jobsLabel(roles)}`} subtitle={does}>
        {shortcuts.map(s => <Button key={s.href} variant="secondary" size="sm" onClick={() => router.push(s.href)}>{s.label}</Button>)}
        {!locked && hasJob && !everyList && <Button variant="ghost" size="sm" onClick={() => setOthers(true)}>Other jobs</Button>}
        <Button variant="ghost" size="sm" onClick={() => router.push("/supply-chain/guide")}>How to</Button>
        <button type="button" onClick={load} title="Refresh" aria-label="Refresh" className="p-2 rounded-lg hover:bg-stone-800 text-stone-500"><RefreshCw size={15} className={busy ? "animate-spin" : ""} /></button>
      </ListPageHeader>
      {loaded && tabs.length > 0 && <nav aria-label="Whose work" className="flex flex-wrap gap-1.5 border-b border-stone-800 px-6 py-3">
        {own.length > 1 && <button type="button" aria-pressed={!picked} onClick={() => setChosen(null)} className={tab(!picked)}>All my jobs</button>}
        {tabs.map(r => (
          <button key={r} type="button" aria-pressed={roles.length === 1 && roles[0] === r} onClick={() => choose(r)} className={tab(roles.length === 1 && roles[0] === r)}>
            {WORK_ROLE_INFO[r].label}{data && count(r) > 0 && <span className={`ml-1.5 tabular-nums ${urgent(r) ? "text-rose-400" : "text-stone-400"}`}>{count(r)}</span>}
          </button>
        ))}
      </nav>}
      {err && <p role="alert" className="px-6 py-2 text-[13px] text-rose-400">{err}</p>}
      <div className="flex-1 overflow-y-auto px-6 py-4">
        {!locked && <SetupCard />}
        {(roles.includes("manager") || roles.includes("planner")) && <div className="mb-4 empty:hidden"><LateStrip /></div>}
        {!data || !loaded ? (!err && <div className="flex items-center justify-center gap-2 py-10 text-[13px] text-stone-500"><Loader2 size={15} className="animate-spin" /> Loading…</div>)
          : mine.length === 0 ? (
            <div className="py-10 text-center">
              <CheckCircle2 size={22} className="mx-auto text-emerald-400" />
              <p className="mt-2 text-[15px] font-semibold text-stone-100">Nothing is waiting</p>
              <p className="text-[13px] text-stone-400">{roles.length === 1 ? `${does} ` : ""}New work appears here by itself.</p>
            </div>
          ) : (
            <ul className="mx-auto max-w-[1100px] divide-y divide-stone-800 rounded-lg border border-stone-800 bg-card">
              {mine.map(t => (
                <li key={t.key} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
                  <div className="min-w-0 flex-1 basis-[320px]">
                    <p className="flex items-center gap-2 text-[15px] font-semibold text-stone-100">{t.tone?.colour && <ShadeDot colour={t.tone.colour} depth={t.tone.depth} size={16} />}{t.title}</p>
                    <p className="text-[13px] text-stone-400">{roles.length > 1 && <span className="text-stone-200">{WORK_ROLE_INFO[t.role].label}: </span>}{t.detail}</p>
                  </div>
                  <p className={`w-32 text-[13px] ${DATE[t.state]}`}>
                    {t.state === "stopped" ? "Stopped" : t.state === "late" ? "Late" : ""}{t.date ? <span className="block font-normal">{formatDateShort(t.date)}</span> : null}
                  </p>
                  <Button className="w-full sm:w-[240px] justify-center" onClick={() => act(t)}>{t.button}</Button>
                </li>
              ))}
            </ul>
          )}
        {data && !locked && !own.length && !chosen && !kept && (
          <p className="mx-auto mt-3 max-w-[1100px] text-[12px] text-stone-500">Choose your job above; this device remembers it. An admin can set it for each person in <Link href="/supply-chain/users" className="text-sky-400 hover:underline">Users</Link>.</p>
        )}
      </div>
      {open?.kind === "lot" && data && <LotDrawer lines={open.lines} free={data.waiting} shades={data.shades} onClose={() => setOpen(null)} onDone={id => { setOpen(null); router.push(`/supply-chain/dye-lots/${id}`); }} />}
      {open?.kind === "start" && <PreflightDrawer batchId={open.batchId} onClose={() => setOpen(null)} onStarted={m => changed(m)} />}
      {open?.kind === "work" && <FinishingDrawer batchId={open.batchId} onClose={() => changed()} />}
      {open?.kind === "invoice" && <InvoiceDeliveriesDrawer deliveryIds={open.deliveryIds} onClose={() => setOpen(null)} onDone={m => changed(m)} />}
      {open?.kind === "messages" && <MessagesDrawer partyId={open.partyId} orderId={open.orderId} onClose={() => changed()} onChanged={load} />}
      {jobs.drawer}
      {orders.drawer}
      <Toast toast={toast} onClose={() => setToast(null)} />
    </ListPage>
  );
}
