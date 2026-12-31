"use client";

/**
 * Job Board: every job in the dye house, in the column of the stage it is really at, with the one thing to do next on each card.
 * Stages are worked out (lib/dyeing/job-flow.ts), never dragged: a card moves when the work is done.
 */

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowRight, Loader2, PackagePlus, RefreshCw } from "lucide-react";
import { Button, EmptyState, Toast } from "@/components/ui";
import { ListPage, ListPageHeader } from "@/components/list-view";
import { ListSearch } from "@/components/list-chrome";
import { LotDrawer, type ShadeOption } from "@/components/dye-lots/lot-drawer";
import { ShadeName } from "@/components/shade-name";
import { useJob } from "@/components/use-job";
import { useOrderActions } from "@/components/customer-orders/actions";
import { useJobActions } from "@/components/jobs/actions";
import { fmt, formatDateShort, localToday } from "@/lib/format";
import { groupWaiting } from "@/lib/dyeing/waiting-groups";
import { LAB_NEED_TEXT } from "@/lib/dyeing/approval-gate";
import { dueState } from "@/lib/dyeing/job-card";
import { dutyOfNext, whoHolds } from "@/lib/dyeing/job-duties";
import { JOB_STAGES, JOB_STAGE_LABELS, type JobStage } from "@/lib/dyeing/job-flow";
import type { Job } from "@/lib/dyeing/job-flow-server";
import type { AwaitedColour } from "@/lib/dyeing/orders-server";
import type { ReceivedLine } from "@/lib/dyeing/dye-lot-server";

type Board = { jobs: Job[]; waiting: ReceivedLine[]; ordered: AwaitedColour[]; closed: number; shades: ShadeOption[]; loose?: { id: string; batchNo: string | null; promisedDate: string | null; plannedStart: string | null }[] };

const DUE: Record<string, string> = { none: "text-stone-500", late: "text-rose-400 font-semibold", soon: "text-amber-400", ok: "text-stone-400" };
const pill = (on: boolean) => `h-8 px-3 rounded-md text-[12px] ring-1 ${on ? "ring-stone-600 bg-stone-700 text-stone-100" : "ring-stone-700 bg-stone-800 text-stone-400 hover:text-stone-200"}`;

export function JobBoard() {
  const { may } = useJob();
  const router = useRouter();
  const [data, setData] = useState<Board | null>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [search, setSearch] = useState("");
  const [only, setOnly] = useState<"late" | "stopped" | null>(null);
  const [closed, setClosed] = useState(false);
  const [creating, setCreating] = useState<ReceivedLine[] | null>(null);
  const [toast, setToast] = useState<{ message: string; type: string } | null>(null);
  const today = localToday();

  async function load(withClosed = closed) {
    setBusy(true);
    try {
      const res = await fetch(`/api/customer-stock/jobs${withClosed ? "?closed=1" : ""}`);
      const d = await res.json().catch(() => null);
      if (!res.ok || !d?.jobs) throw new Error(d?.error || "Could not load the jobs");
      setData(d); setErr("");
    } catch (e) { setErr(e instanceof Error ? e.message : "Could not load the jobs"); }
    finally { setBusy(false); }
  }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { load(closed); }, [closed]);

  const { act, drawer } = useJobActions({ onChanged: message => { if (message) setToast({ message, type: "success" }); load(); } });

  const orderActions = useOrderActions({ onChanged: (message, type = "success") => { if (message) setToast({ message, type }); load(); } });

  const groups = useMemo(() => groupWaiting(data?.waiting ?? []), [data]);
  const isLate = (d: string | null, stage?: JobStage) => dueState(d, today) === "late" && stage !== "invoice" && stage !== "closed";
  const text = search.trim().toLowerCase();
  const has = (...v: (string | null | undefined)[]) => !text || v.some(x => x?.toLowerCase().includes(text));
  const jobs = (data?.jobs ?? []).filter(j => has(j.dyeLotNo, j.partyName, j.shade, j.colourCode, ...j.machines, ...j.orders.flatMap(o => [o.no, o.customerRef]))
    && (only !== "late" || isLate(j.expectedDate, j.flow.stage)) && (only !== "stopped" || j.flow.stops.length > 0));
  const waiting = groups.filter(g => has(g.partyName, g.shade, ...g.gatePasses, ...g.orders) && (only !== "late" || isLate(g.expectedDate)) && only !== "stopped");
  const ordered = (data?.ordered ?? []).filter(o => has(o.orderNo, o.customerRef, o.partyName, o.shade, o.colourRef, ...o.fabrics) && (only !== "late" || isLate(o.expectedDate)) && only !== "stopped");
  const late = (data?.ordered ?? []).filter(o => isLate(o.expectedDate)).length + (data?.jobs ?? []).filter(j => isLate(j.expectedDate, j.flow.stage)).length + groups.filter(g => isLate(g.expectedDate)).length;
  const stopped = (data?.jobs ?? []).filter(j => j.flow.stops.length > 0).length;
  const loose = data?.loose ?? [], looseLate = loose.filter(b => isLate(b.promisedDate) || (b.plannedStart != null && b.plannedStart < today)).length;
  const stages = JOB_STAGES.filter(s => s !== "closed" || closed);
  const nothing = !!data && !data.jobs.length && !groups.length && !data.ordered.length && !data.closed;

  return (
    <ListPage>
      <ListPageHeader title="Job board" subtitle="Every job from the customer's order to the invoice. Each card shows the next thing to do.">
        <ListSearch value={search} onChange={setSearch} placeholder="Search lot, order, colour…" />
        <button type="button" aria-pressed={only === "late"} className={pill(only === "late")} onClick={() => setOnly(o => (o === "late" ? null : "late"))}>Late ({late})</button>
        <button type="button" aria-pressed={only === "stopped"} className={pill(only === "stopped")} onClick={() => setOnly(o => (o === "stopped" ? null : "stopped"))}>Stopped ({stopped})</button>
        <button type="button" aria-pressed={closed} className={pill(closed)} onClick={() => setClosed(c => !c)}>Closed ({data?.closed ?? 0})</button>
        <button type="button" onClick={() => load()} title="Refresh" aria-label="Refresh" className="p-2 rounded-lg hover:bg-stone-800 text-stone-500"><RefreshCw size={15} className={busy ? "animate-spin" : ""} /></button>
        {may("receive") && <Button icon={PackagePlus} onClick={() => router.push("/supply-chain/customer-stock?new=1")}>Receive goods</Button>}
      </ListPageHeader>
      {err && <p className="px-6 py-2 text-[13px] text-rose-400">{err}</p>}
      {loose.length > 0 && (
        <p className="px-6 pt-3 text-[12px] text-stone-400">
          {loose.length} open batch{loose.length === 1 ? " is" : "es are"} not part of a dye lot, so {loose.length === 1 ? "it has" : "they have"} no card here{looseLate ? <span className="text-rose-400">, and {looseLate} {looseLate === 1 ? "is" : "are"} late</span> : null}. <Link href="/supply-chain/loads" className="text-sky-400 hover:underline">See Machine Batches</Link>
        </p>
      )}
      {!data ? (!err && <div className="flex items-center gap-2 text-[13px] text-stone-500 py-10 justify-center"><Loader2 size={15} className="animate-spin" /> Loading…</div>)
        : nothing ? <div className="p-6"><EmptyState icon={PackagePlus} title="No jobs yet" description="Enter a customer's order, or receive their goods. They appear here, and each step tells you the next one until the invoice." /></div>
        : (
          <div className="flex-1 overflow-auto px-6 py-4">
            <div className="flex gap-2.5 min-h-full">
              {stages.map(stage => {
                const cards = jobs.filter(j => j.flow.stage === stage);
                const count = stage === "ordered" ? ordered.length : stage === "waiting" ? waiting.length : cards.length;
                const kg = stage === "ordered" ? ordered.reduce((s, o) => s + o.toCome, 0) : stage === "waiting" ? waiting.reduce((s, g) => s + g.kg, 0) : cards.reduce((s, j) => s + j.kg, 0);
                return (
                  <section key={stage} aria-label={JOB_STAGE_LABELS[stage]} className="flex-1 min-w-[148px] max-w-[320px]">
                    <header className="sticky top-0 z-10 bg-stone-950 pb-2 mb-1 border-b border-stone-800">
                      <h2 className="text-[13px] font-semibold text-stone-100">{JOB_STAGE_LABELS[stage]} <span className="font-normal text-stone-500 tabular-nums">{count}</span></h2>
                      <p className="text-[11px] text-stone-500 tabular-nums">{count ? `${fmt.weight(kg)} kg` : "Nothing here"}</p>
                    </header>
                    <ul className="space-y-2 pt-1">
                      {stage === "ordered" ? ordered.map(o => {
                        const ref = { orderId: o.orderId, partyId: o.partyId, colourId: o.id, shadeId: o.shadeId, shade: o.shade };
                        return (
                          <li key={o.id} className="rounded-lg border border-stone-800 bg-card p-3 text-[12px]">
                            <Link href={`/supply-chain/customer-orders/${o.orderId}`} className="block rounded-md group">
                              <p className="font-mono text-[13px] font-semibold text-stone-100 group-hover:underline break-words">{o.customerRef ?? o.orderNo}</p>
                              <p className="text-stone-200">{o.partyName}</p>
                              <p className="text-stone-300"><ShadeName name={o.shade} colour={o.colour} depth={o.depth} size={14} /></p>
                              <p className="text-stone-500 tabular-nums">{fmt.weight(o.toCome)} kg to come{o.received > 0 ? ` of ${fmt.weight(o.ordered)}` : ""}</p>
                            </Link>
                            <Due date={o.expectedDate} today={today} />
                            {o.labDip === "pending" && <Next who={may("lab") ? null : whoHolds("lab")} label="Approve the lab dip" detail="It can be settled before the fabric arrives." onClick={() => orderActions.act(ref, "labdip")} />}
                            <Next who={may("receive") ? null : whoHolds("receive")} label="Receive the fabric" onClick={() => orderActions.act(ref, "receive")} />
                          </li>
                        );
                      }) : stage === "waiting" ? waiting.map(g => (
                        <li key={g.key} className="rounded-lg border border-stone-800 bg-card p-3 text-[12px]">
                          <p className="text-[13px] font-semibold text-stone-100">{g.partyName}</p>
                          <p className="text-stone-300">{g.shade ? <ShadeName name={g.shade} colour={g.colour} depth={g.depth} size={14} /> : <span className="text-amber-400">No colour given</span>}</p>
                          <p className="text-stone-500 tabular-nums">{g.rolls ? `${g.rolls} rolls · ` : ""}{fmt.weight(g.kg)} kg</p>
                          {g.orders.length > 0 && <p className="text-stone-500">Order {g.orders.join(", ")}</p>}
                          <p className="text-stone-500">{g.gatePasses.length ? `Gate pass ${g.gatePasses.join(", ")}` : `${g.lines.length} line${g.lines.length === 1 ? "" : "s"}`}</p>
                          {g.lab && <p className="text-amber-400">{LAB_NEED_TEXT[g.lab.need]}</p>}
                          <Due date={g.expectedDate} today={today} />
                          <Next who={may("plan") ? null : whoHolds("plan")} label="Make the dye lot" onClick={() => setCreating(g.lines)} />
                        </li>
                      )) : cards.map(j => (
                        <li key={j.id} className={`rounded-lg border bg-card p-3 text-[12px] ${j.flow.stops.length ? "border-rose-700/60" : "border-stone-800"}`}>
                          <Link href={`/supply-chain/dye-lots/${j.id}`} className="block rounded-md group">
                            <p className="font-mono text-[13px] font-semibold text-stone-100 group-hover:underline">{j.dyeLotNo}{j.isSample && <span className="ml-2 font-sans text-[11px] font-normal text-sky-400">Sample</span>}</p>
                            <p className="text-stone-200">{j.partyName}</p>
                            <p className="text-stone-300"><ShadeName name={j.shade} colour={j.colour} depth={j.depth} size={14} />{j.colourCode ? <span className="text-stone-500"> · {j.colourCode}</span> : null}</p>
                            <p className="text-stone-500 tabular-nums">{j.rolls ? `${j.rolls} rolls · ` : ""}{fmt.weight(j.kg)} kg</p>
                            {j.machines.length > 0 && <p className="text-stone-500">{j.machines.join(", ")}{stage === "planned" ? ` · ${j.plannedStart ? formatDateShort(j.plannedStart, { year: false }) : "no day set"}` : ""}</p>}
                          </Link>
                          <Due date={j.expectedDate} today={today} done={stage === "invoice" || stage === "closed"} />
                          {j.flow.stops.map(s => <p key={s} className="mt-1 text-rose-400">{s}</p>)}
                          {j.flow.next && <Next who={may(...dutyOfNext(j.flow.next, j.flow.stage)) ? null : whoHolds(...dutyOfNext(j.flow.next, j.flow.stage))} label={j.flow.next.label} detail={j.flow.next.detail} onClick={() => act(j, j.flow.next!)} />}
                        </li>
                      ))}
                    </ul>
                  </section>
                );
              })}
            </div>
          </div>
        )}
      {creating && data && <LotDrawer lines={creating} free={data.waiting} shades={data.shades} onClose={() => setCreating(null)}
        onDone={id => { setCreating(null); router.push(`/supply-chain/dye-lots/${id}`); }} />}
      {drawer}
      {orderActions.drawer}
      <Toast toast={toast} onClose={() => setToast(null)} />
    </ListPage>
  );
}

function Due({ date, today, done }: { date: string | null; today: string; done?: boolean }) {
  if (!date) return <p className="text-stone-500">No completion date</p>;
  const state = done ? "none" : dueState(date, today);
  return <p className={DUE[state]}>{state === "late" ? "Late: was due" : "Due"} {formatDateShort(date)}</p>;
}

/** `who` = the step is another job's: say whose, and offer no button. */
function Next({ label, detail, who, onClick }: { label: string; detail?: string; who: string | null; onClick: () => void }) {
  if (who) return <p className="mt-2 text-stone-400" title={detail}>Next: {label} <span className="text-stone-500">({who})</span></p>;
  return (
    <button type="button" onClick={onClick} title={detail}
      className="mt-2 w-full flex items-center justify-between gap-2 rounded-md border border-stone-700 bg-stone-900 px-2.5 py-2 text-left text-[12px] font-semibold text-primary-ink hover:bg-stone-800 transition-colors">
      {label} <ArrowRight size={13} className="flex-shrink-0" />
    </button>
  );
}
