"use client";

/**
 * Batch schedule: machines down the side, days across. Each day shows the batches planned on that machine and how
 * much of its working time they take. Drag a planned batch to another day or machine; after a stoppage, push the
 * plan forward to where it fits. Planning only: nothing here moves stock or posts.
 */

import { useEffect, useState } from "react";
import { ChevronLeft, ChevronRight, PauseCircle } from "lucide-react";
import { useJob } from "@/components/use-job";
import { Button, Toast } from "@/components/ui";
import { Drawer, DrawerFooter, Field, SelectField, controlInset, t } from "@/components/form-kit";
import { DOWNTIME_REASONS } from "@/lib/inventory/production-performance";
import { addDay } from "@/lib/dyeing/schedule";
import { askConfirm } from "@/lib/dialogs";
import { fmt, formatDateShort, localToday } from "@/lib/format";

type Cell = { day: string; batches: string[]; bookedHours: number; downHours: number; availableHours: number | null; usedPct: number | null; over: boolean };
type Machine = { id: string; name: string; hoursPerDay: number | null; units: number; cycleHours: number | null; maxLoad: number | null; uom: string | null; cells: Cell[] };
type Batch = { id: string; batchNo: string | null; workCentreId: string; status: string; day: string | null; qty: number; uom: string | null; customer: string | null; formula: string | null; shade: string | null; promisedDate: string | null };
type Stop = { id: string; workCentreId: string; start: number; end: number; reason: string; notes: string | null; open: boolean };
type Board = { days: string[]; machines: Machine[]; batches: Batch[]; stoppages: Stop[] };

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const weekday = (d: string) => WEEKDAYS[new Date(Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10)))).getUTCDay()];
const at = (ms: number) => { const d = new Date(ms); return `${formatDateShort(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`)} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; };
const reasonLabel = (code: string) => DOWNTIME_REASONS.find(r => r.code === code)?.label ?? code;

export function BatchSchedule() {
  const { may } = useJob();
  const plans = may("plan");
  const [from, setFrom] = useState(() => localToday());
  const [span, setSpan] = useState(7);
  const [board, setBoard] = useState<Board | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const [drag, setDrag] = useState<string | null>(null);
  const [stopOpen, setStopOpen] = useState(false);
  const [moving, setMoving] = useState<Batch | null>(null);
  const [toast, setToast] = useState<any>(null);
  const say = (message: string, type = "success") => setToast({ message, type });
  const tz = new Date().getTimezoneOffset();
  const today = localToday();

  useEffect(() => {
    let live = true;
    fetch(`/api/production/schedule?from=${from}&days=${span}&tz=${tz}`).then(async r => {
      const d = await r.json().catch(() => null);
      if (!live) return;
      if (r.ok && d?.machines) { setBoard(d); setErr(null); } else setErr(d?.error || "Could not load the schedule.");
    }).catch(() => live && setErr("Could not load the schedule."));
    return () => { live = false; };
  }, [from, span, tz, tick]);

  async function send(moves: { id: string; day: string | null; workCentreId?: string }[], done: string) {
    const r = await fetch("/api/production/schedule", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ moves }) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) say(d?.error || "Could not move the batch", "error"); else say(done);
    setTick(x => x + 1);
  }

  async function order(m: Machine, day: string) {
    const r = await fetch("/api/production/schedule", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ order: { workCentreId: m.id, day } }) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) say(d?.error || "Could not set the order", "error"); else say(`${m.name}, ${formatDateShort(day)}: light to dark.`);
    setTick(x => x + 1);
  }

  async function push(m: Machine) {
    const r = await fetch(`/api/production/schedule?push=${m.id}&from=${today}&tz=${tz}`);
    const d = await r.json().catch(() => ({}));
    if (!r.ok) return say(d?.error || "Could not work out the new plan", "error");
    if (!d.moves?.length) return say(`Nothing on ${m.name} needs to move.`);
    const lines = d.moves.map((x: any) => `${x.batchNo} to ${formatDateShort(x.to)}`).join(", ");
    const rest = d.unplaced ? ` ${d.unplaced} could not be placed in the next 60 days.` : "";
    if (!await askConfirm(`Move ${d.moves.length} batch${d.moves.length === 1 ? "" : "es"} on ${m.name}? ${lines}.${rest}`)) return;
    send(d.moves.map((x: any) => ({ id: x.id, day: x.to })), `Plan for ${m.name} updated.`);
  }

  function drop(machine: Machine, day: string, id: string) {
    const b = board?.batches.find(x => x.id === id);
    setDrag(null);
    if (!b || (b.day === day && b.workCentreId === machine.id)) return;
    send([{ id: b.id, day, workCentreId: machine.id }], `${b.batchNo} moved to ${machine.name}, ${formatDateShort(day)}.`);
  }

  const by = new Map((board?.batches ?? []).map(b => [b.id, b]));
  const unscheduled = (board?.batches ?? []).filter(b => b.status === "Planned" && !b.day);
  const overdue = (board?.batches ?? []).filter(b => b.status === "Planned" && b.day && b.day < today);
  const overDays = (board?.machines ?? []).reduce((n, m) => n + m.cells.filter(c => c.over).length, 0);
  const noHours = (board?.machines ?? []).filter(m => m.hoursPerDay == null || !m.cycleHours);

  const chip = (b: Batch) => (
    <div key={b.id} draggable={plans && b.status === "Planned"} onDragStart={e => { e.dataTransfer.setData("text/plain", b.id); setDrag(b.id); }} onDragEnd={() => setDrag(null)}
      onClick={() => { if (plans && b.status === "Planned") setMoving(b); }} title={plans && b.status === "Planned" ? "Drag, or click to move" : undefined}
      className={`rounded-md ring-1 ring-stone-700 bg-stone-800 px-2 py-1 text-left ${plans && b.status === "Planned" ? "cursor-grab" : ""} ${b.status === "Done" ? "opacity-60" : ""}`}>
      <div className="flex items-center justify-between gap-2">
        <span className="font-mono text-[11px] text-stone-100">{b.batchNo}</span>
        {b.status !== "Planned" && <span className={`text-[11px] ${b.status === "Running" ? "text-sky-400" : "text-stone-500"}`}>{b.status}</span>}
      </div>
      <div className="text-[11px] text-stone-400 truncate">{b.customer ?? "Our own stock"}{(b as any).depth ? ` · ${(b as any).depth}` : ""}</div>
      {(b as any).noFormula && <div className="text-[11px] text-amber-400">No formula (chemicals unchecked)</div>}
      {(b as any).short?.length > 0 && <div className="text-[11px] text-rose-400 break-words">Short: {(b as any).short.join(", ")}</div>}
      <div className="text-[11px] text-stone-500 truncate">{fmt.weight(b.qty)} {b.uom ?? ""}{b.formula ? ` · ${b.formula}` : ""}</div>
      {(b.shade || b.promisedDate) && (
        // Red once the planned day, or today for one with no day, is past what the customer was promised.
        <div className={`text-[11px] break-words ${b.status !== "Done" && b.promisedDate && (b.day ?? today) > b.promisedDate ? "text-rose-400" : "text-stone-300"}`}>
          {[b.shade, b.promisedDate ? `due ${formatDateShort(b.promisedDate)}` : null].filter(Boolean).join(" · ")}
        </div>
      )}
    </div>
  );

  const nav = "h-8 flex items-center justify-center rounded-md ring-1 text-[12px]";
  const off = "ring-stone-700 bg-stone-800 text-stone-400 hover:text-stone-200";

  return (
    <div className="flex flex-col h-[calc(100vh-44px)]">
      <div className="px-6 py-4 border-b border-stone-800 bg-stone-950 flex-shrink-0">
        <div className="flex items-start justify-between gap-4 flex-wrap">
          <div>
            <h1 className="text-[20px] font-semibold text-white tracking-tight">Batch schedule</h1>
            <p className="text-[13px] text-stone-400 mt-0.5">What each machine has planned and how much of its day is taken.{plans ? " Drag a planned batch to another day or machine." : ""} Every day counts as a working day.</p>
          </div>
          {may("stoppage") && <Button variant="ghost" icon={PauseCircle} onClick={() => setStopOpen(true)}>Log a stoppage</Button>}
        </div>
        <div className="flex flex-wrap items-center gap-2 mt-3">
          <button aria-label="Earlier" onClick={() => setFrom(addDay(from, -span))} className={`${nav} w-8 ${off}`}><ChevronLeft size={14} /></button>
          <button onClick={() => setFrom(today)} className={`${nav} px-3 ${off}`}>Today</button>
          <button aria-label="Later" onClick={() => setFrom(addDay(from, span))} className={`${nav} w-8 ${off}`}><ChevronRight size={14} /></button>
          {[7, 14].map(n => (
            <button key={n} onClick={() => setSpan(n)} className={`${nav} px-3 ${span === n ? "ring-stone-600 bg-stone-700 text-stone-100" : off}`}>{n} days</button>
          ))}
          {board && <p className="text-[13px] text-stone-400 ml-2">
            <span className={overDays ? "text-rose-400" : ""}>{overDays} over-booked machine day{overDays === 1 ? "" : "s"}</span>
            {" · "}<span className={overdue.length ? "text-amber-400" : ""}>{overdue.length} past their planned day</span>
            {" · "}{unscheduled.length} without a day
          </p>}
        </div>
      </div>

      <div className="flex-1 overflow-auto px-6 py-4 space-y-4">
        {err ? <p className="text-[13px] text-rose-400">{err}</p> : !board ? <p className="text-[13px] text-stone-500">Loading…</p> : board.machines.length === 0 ? (
          <p className={t.secondary}>No machine has a batch size or hours per batch yet. Set them on Machines.</p>
        ) : (
          <>
            {noHours.length > 0 && <div className="rounded-lg border border-amber-700/60 px-3 py-2 text-[13px] text-amber-300">
              {noHours.map(m => m.name).join(", ")}: set working hours a day and hours per batch on Machines to see how full {noHours.length === 1 ? "it is" : "they are"}.
            </div>}
            {(unscheduled.length > 0 || overdue.length > 0) && (
              <div className="rounded-lg border border-stone-800 p-3">
                <h2 className="text-[13px] font-semibold text-stone-200 mb-2">Waiting for a day (drag onto the calendar)</h2>
                <div className="flex flex-wrap gap-2">
                  {[...overdue, ...unscheduled].map(b => (
                    <div key={b.id} className="w-48">{chip(b)}<div className={`text-[11px] mt-0.5 ${b.day ? "text-amber-400" : "text-stone-500"}`}>{b.day ? `was ${formatDateShort(b.day)}` : "no day set"} · {board.machines.find(m => m.id === b.workCentreId)?.name}</div></div>
                  ))}
                </div>
              </div>
            )}
            <div className="rounded-lg border border-stone-800 overflow-x-auto">
              <table className="w-full table-fixed text-[12px]" style={{ minWidth: 180 + board.days.length * 150 }}>
                <thead>
                  <tr className="border-b border-stone-800">
                    <th className="w-[180px] px-3 py-2 text-left font-semibold text-stone-300">Machine</th>
                    {board.days.map(d => <th key={d} className={`px-2 py-2 text-left font-semibold ${d === today ? "text-stone-100" : "text-stone-400"}`}>{weekday(d)} {formatDateShort(d)}{d === today ? " · today" : ""}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {board.machines.map(m => (
                    <tr key={m.id} className="border-b border-stone-800/60 last:border-0 align-top">
                      <td className="px-3 py-2">
                        <div className="text-[13px] font-semibold text-stone-100">{m.name}</div>
                        <div className="text-[11px] text-stone-500">{m.maxLoad != null ? `${fmt.qty(m.maxLoad)} ${m.uom ?? ""} · ` : ""}{m.cycleHours ? `${fmt.qty(m.cycleHours)} h a batch` : "no batch time"}{m.hoursPerDay != null ? ` · ${fmt.qty(m.hoursPerDay)} h a day` : ""}{m.units > 1 ? ` · ${m.units} units` : ""}</div>
                        {plans && m.hoursPerDay != null && m.cycleHours ? <button onClick={() => push(m)} className="mt-1 text-[11px] text-sky-400 hover:underline">Push plan forward</button> : null}
                      </td>
                      {m.cells.map(c => (
                        <td key={c.day} onDragOver={e => e.preventDefault()} onDrop={e => { e.preventDefault(); if (plans) drop(m, c.day, e.dataTransfer.getData("text/plain") || drag || ""); }} className={`px-2 py-2 border-l border-stone-800/60 ${c.over ? "bg-rose-500/10" : ""}`}>
                          {c.availableHours != null && (c.bookedHours > 0 || c.downHours > 0) && (
                            <div className="mb-1">
                              <div className="h-1.5 rounded-full bg-stone-800 overflow-hidden"><div className={`h-full ${c.over ? "bg-rose-500" : "bg-sky-500"}`} style={{ width: `${Math.min(100, c.usedPct ?? 100)}%` }} /></div>
                              <div className={`text-[11px] mt-0.5 tabular-nums ${c.over ? "text-rose-400" : "text-stone-500"}`}>{fmt.qty(c.bookedHours)} of {fmt.qty(c.availableHours)} h</div>
                            </div>
                          )}
                          {(c as any).cleanDownHours > 0 && <div className="text-[11px] text-amber-400 mb-1">includes {fmt.qty((c as any).cleanDownHours)} h clean-down</div>}
                          {plans && c.batches.length > 1 && <button type="button" onClick={() => order(m, c.day)} className="mb-1 text-[11px] text-sky-400 hover:underline">Suggest order</button>}
                          {c.downHours > 0 && <div className="text-[11px] text-amber-400 mb-1">stopped {fmt.qty(c.downHours)} h</div>}
                          <div className="space-y-1">{c.batches.map(id => by.get(id)).filter((b): b is Batch => !!b).map(chip)}</div>
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {board.stoppages.length > 0 && (
              <div>
                <h2 className="text-[15px] font-semibold text-stone-100">Stoppages in these days</h2>
                <ul className="mt-1 space-y-0.5">{board.stoppages.map(s => (
                  <li key={s.id} className="text-[12px] text-stone-400">
                    <span className="text-stone-200">{board.machines.find(m => m.id === s.workCentreId)?.name}</span> · {reasonLabel(s.reason)} · from {at(s.start)} {s.open ? "· still stopped" : `to ${at(s.end)}`}{s.notes ? ` · ${s.notes}` : ""}
                  </li>
                ))}</ul>
              </div>
            )}
          </>
        )}
      </div>
      {moving && board && <MoveDrawer batch={moving} machines={board.machines} today={today} onClose={() => setMoving(null)}
        onMove={(day, workCentreId) => { setMoving(null); send([{ id: moving.id, day, workCentreId }], `${moving.batchNo} moved.`); }} />}
      {stopOpen && board && <StoppageDrawer machines={board.machines} onClose={() => setStopOpen(false)} onDone={() => { setStopOpen(false); setTick(x => x + 1); say("Stoppage recorded. Use Push plan forward on that machine to re-plan it."); }} />}
      <Toast toast={toast} onClose={() => setToast(null)} />
    </div>
  );
}

export function StoppageDrawer({ machines, onClose, onDone }: { machines: Pick<Machine, "id" | "name">[]; onClose: () => void; onDone: () => void }) {
  const [workCentreId, setWc] = useState("");
  const [reason, setReason] = useState("breakdown");
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function save() {
    setSaving(true); setErr(null);
    const r = await fetch("/api/production/downtime", {
      method: "POST", headers: { "Content-Type": "application/json" },
      // datetime-local is the viewer's local time; sent as an instant.
      body: JSON.stringify({ workCentreId, reason, startedAt: start ? new Date(start).toISOString() : "", endedAt: end ? new Date(end).toISOString() : null, notes }),
    });
    const d = await r.json().catch(() => ({}));
    setSaving(false);
    if (!r.ok) return setErr(d?.error || "Could not record the stoppage.");
    onDone();
  }

  return (
    <Drawer title="Log a stoppage" subtitle="A breakdown, a wait, or planned maintenance. It takes that time out of the machine's day." onClose={onClose}
      footer={<DrawerFooter saving={saving} onClose={onClose} onSave={save} saveLabel="Record stoppage" err={err} saveDisabled={!workCentreId || !start} />}>
      <div className="space-y-4">
        <Field label="Machine"><SelectField inset value={workCentreId} onChange={e => setWc(e.target.value)}><option value="">Choose…</option>{machines.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}</SelectField></Field>
        <Field label="Reason"><SelectField inset value={reason} onChange={e => setReason(e.target.value)}>{DOWNTIME_REASONS.map(r => <option key={r.code} value={r.code}>{r.label}</option>)}</SelectField></Field>
        <Field label="Stopped from"><input type="datetime-local" className={controlInset} value={start} onChange={e => setStart(e.target.value)} /></Field>
        <Field label="Until" hint="Leave empty if it is still stopped."><input type="datetime-local" className={controlInset} value={end} onChange={e => setEnd(e.target.value)} /></Field>
        <Field label="Note"><input className={controlInset} value={notes} onChange={e => setNotes(e.target.value)} /></Field>
      </div>
    </Drawer>
  );
}

/** Moving a batch without dragging: a tablet on the floor has no drag and drop. */
function MoveDrawer({ batch, machines, today, onClose, onMove }: { batch: Batch; machines: Machine[]; today: string; onClose: () => void; onMove: (day: string | null, workCentreId: string) => void }) {
  const [day, setDay] = useState(batch.day ?? today);
  const [workCentreId, setWc] = useState(batch.workCentreId);
  return (
    <Drawer title={`Move ${batch.batchNo}`} subtitle={`${batch.customer ?? "Our own stock"} · ${fmt.weight(batch.qty)} ${batch.uom ?? ""}`} onClose={onClose}
      footer={<DrawerFooter saving={false} onClose={onClose} onSave={() => onMove(day || null, workCentreId)} saveLabel="Move batch" />}>
      <div className="space-y-4">
        <Field label="Machine"><SelectField inset value={workCentreId} onChange={e => setWc(e.target.value)}>{machines.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}</SelectField></Field>
        <Field label="Planned day" hint="Leave empty to take it off the calendar."><input type="date" className={controlInset} value={day} onChange={e => setDay(e.target.value)} /></Field>
      </div>
    </Drawer>
  );
}
