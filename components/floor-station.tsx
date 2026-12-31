"use client";

/**
 * Floor station: the batch list as the person doing the work needs it, one station at a time, with large touch targets.
 * Dye kitchen weighs, the machine starts, the dye master checks the shade and drains, finishing records each step, inspection checks. Every action is the same one the
 * Machine Batches screen uses, so nothing here has rules of its own. A barcode scanner types into the search box.
 */

import { useEffect, useState } from "react";
import { PauseCircle, RefreshCw, ScanLine } from "lucide-react";
import { ShadeName } from "@/components/shade-name";
import { useJob } from "@/components/use-job";
import { Button, Toast } from "@/components/ui";
import { Drawer, controlInset } from "@/components/form-kit";
import { askConfirm } from "@/lib/dialogs";
import { FinishingDrawer } from "@/components/dye-lots/finishing-drawer";
import { PreflightDrawer } from "@/components/dye-lots/preflight-drawer";
import { fmt, formatDateShort, localToday } from "@/lib/format";
import type { WorkRole } from "@/lib/dyeing/work-roles";
import { STATIONS as STATION_IDS, atStation, type Station } from "@/lib/dyeing/batch-list";
import { SUGGESTED_CHECKS } from "@/lib/dyeing/loss";
import { dueState } from "@/lib/dyeing/job-card";
import { FinishLoadDrawer } from "@/components/loads/finish-drawer";
import { WeighIngredients, type IngredientLine } from "@/components/loads/weigh-ingredients";
import { WaitingWeights } from "@/components/loads/waiting-weights";
import { StoppageDrawer } from "@/components/batch-schedule";

type Batch = {
  id: string; batchNo: string | null; status: string; plannedQty: number; plannedStart: string | null; workCentreId: string; machine: string;
  loadUom: string | null; ownerName: string | null; ownerPartyId: string | null; formula: { code: string; version: number; name: string } | null;
  shade?: string | null; colour?: string | null; depth?: string | null; promisedDate?: string | null; rollCount?: number; quality?: string; endedAt?: string | null; startedAt?: string | null;
  dyeLotId?: string | null; dyeLotNo?: string | null; drainedAt?: string | null; weighed?: boolean; consumed?: boolean; left?: number | null;
  sources: { lotNo: string | null; sourceLotNo: string | null; itemName: string }[];
};
const STATIONS: { id: Station; label: string; hint: string }[] = [
  { id: "kitchen", label: "Dye kitchen", hint: "Weigh the dyes and chemicals for the next batches." },
  { id: "machine", label: "Machine", hint: "Start the next batch once its checks pass." },
  { id: "shade", label: "Dye master", hint: "Check the colour in the bath, top up, then drain." },
  { id: "finishing", label: "Finishing", hint: "Record each finishing step and the finished weight." },
  { id: "inspection", label: "Inspection", hint: "Record a check on finished batches." },
];
/** Someone held to their job works at the station of that job, or of each of their jobs. */
const STATION_OF: Partial<Record<WorkRole, Station>> = { kitchen: "kitchen", machine: "machine", dyemaster: "shade", finishing: "finishing", quality: "inspection" };
const KEY = "floor-station";
const big = "h-12 px-5 rounded-lg text-[15px] font-semibold disabled:opacity-50";

export function FloorStation() {
  const { job } = useJob();
  const own = (job ?? []).flatMap(j => STATION_OF[j] ?? []), open = STATIONS.filter(s => !own.length || own.includes(s.id));
  const [shownStation, setStation] = useState<Station>("machine");
  const station = open.some(s => s.id === shownStation) ? shownStation : open[0].id;
  const [machine, setMachine] = useState("");
  const [scan, setScan] = useState("");
  const [rows, setRows] = useState<Batch[] | null>(null);
  const [tick, setTick] = useState(0);
  const [finishing, setFinishing] = useState<Batch | null>(null);
  const [weighing, setWeighing] = useState<Batch | null>(null);
  const [stopOpen, setStopOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [toast, setToast] = useState<any>(null);
  const say = (message: string, type = "success") => setToast({ message, type });
  const today = localToday();

  // A tablet stays on its station: remember which one, per device.
  useEffect(() => {
    const [s, m] = (localStorage.getItem(KEY) ?? "").split("|");
    // A link may name the station and the batch (My Work); it does not change what this tablet remembers.
    const q = new URLSearchParams(window.location.search), asked = q.get("station") ?? s;
    if ((STATION_IDS as readonly string[]).includes(asked)) setStation(asked as Station);
    if (q.get("find")) setScan(q.get("find")!); else if (m) setMachine(m);
  }, []);
  const choose = (s: Station, m: string) => { setStation(s); setMachine(m); localStorage.setItem(KEY, `${s}|${m}`); };

  useEffect(() => {
    let live = true;
    fetch("/api/production/batches").then(async r => {
      const d = await r.json().catch(() => null);
      if (!live) return;
      if (r.ok && Array.isArray(d)) setRows(d); else say(d?.error || "Could not load the batches", "error");
    }).catch(() => live && navigator.onLine && say("Could not load the batches", "error"));
    return () => { live = false; };
  }, [tick]);
  // Another station may have moved a batch along.
  useEffect(() => { const t = setInterval(() => setTick(x => x + 1), 60_000); return () => clearInterval(t); }, []);

  const [starting, setStarting] = useState<string | null>(null);
  const [working, setWorking] = useState<string | null>(null);
  const start = (b: Batch) => setStarting(b.id);

  async function check(b: Batch, name: string, result: "Pass" | "Hold" | "Fail", value: string) {
    setBusy(b.id);
    const r = await fetch(`/api/production/batches/${b.id}/checks`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name, result, value, note: "" }) }).catch(() => null);
    if (!r) { setBusy(null); return say(`The internet dropped. Look at the checks of ${b.batchNo} before you record this again.`, "error"); }
    const d = await r.json().catch(() => ({}));
    setBusy(null);
    say(r.ok ? `${b.batchNo}: ${name} ${result.toLowerCase()}.` : d?.error || "Could not record the check", r.ok ? "success" : "error");
    setTick(x => x + 1);
  }

  const all = rows ?? [];
  const machines = [...new Map(all.map(b => [b.workCentreId, b.machine])).entries()].map(([id, name]) => ({ id, name }));
  const code = scan.trim().toLowerCase();
  const inStation = all.filter(b => atStation(b, station));
  /** Still to be done here: a batch already weighed, or one in the bath, is shown but not counted as waiting. */
  const waits = (b: Batch, s: Station) => atStation(b, s) && !(s === "kitchen" && (b.weighed || !b.formula)) && !(s === "machine" && b.status === "Running" && b.dyeLotId);
  const shown = inStation
    .filter(b => !machine || b.workCentreId === machine)
    .filter(b => !code || [b.batchNo, b.dyeLotNo, ...b.sources.flatMap(s => [s.lotNo, s.sourceLotNo])].some(v => v?.toLowerCase().includes(code)))
    .sort((a, b) => station === "inspection"
      ? String(b.endedAt ?? "").localeCompare(String(a.endedAt ?? ""))
      : (waits(a, station) ? 0 : 1) - (waits(b, station) ? 0 : 1) || (a.status === "Running" ? 0 : 1) - (b.status === "Running" ? 0 : 1) || (a.plannedStart ?? "9999").localeCompare(b.plannedStart ?? "9999") || String(a.batchNo).localeCompare(String(b.batchNo)))
    .slice(0, 40);

  const toggle = (on: boolean) => `h-11 px-4 rounded-lg ring-1 text-[15px] ${on ? "ring-stone-600 bg-stone-700 text-stone-100 font-semibold" : "ring-stone-700 bg-stone-800 text-stone-400 hover:text-stone-200"}`;

  return (
    <div className="flex flex-col h-[calc(100vh-44px)]">
      <div className="px-6 py-4 border-b border-stone-800 bg-stone-950 flex-shrink-0">
        <div className="flex items-start justify-between gap-4 flex-wrap">
          <div>
            <h1 className="text-[20px] font-semibold text-white tracking-tight">Floor station</h1>
            <p className="text-[13px] text-stone-400 mt-0.5">{STATIONS.find(s => s.id === station)?.hint}</p>
          </div>
          <div className="flex gap-2">
            {station === "machine" && <Button variant="ghost" icon={PauseCircle} onClick={() => setStopOpen(true)}>Log a stoppage</Button>}
            <button onClick={() => setTick(x => x + 1)} title="Refresh" className="p-2 rounded-lg hover:bg-stone-800 text-stone-500"><RefreshCw size={16} /></button>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 mt-3">
          {open.map(s => <button key={s.id} onClick={() => choose(s.id, machine)} className={toggle(station === s.id)}>{s.label}{all.some(b => waits(b, s.id)) && <span className="ml-1.5 text-[13px] text-stone-400 tabular-nums">{all.filter(b => waits(b, s.id)).length}</span>}</button>)}
          <span className="w-px h-7 bg-stone-800 mx-1" />
          <button onClick={() => choose(station, "")} className={toggle(!machine)}>All machines</button>
          {machines.map(m => <button key={m.id} onClick={() => choose(station, m.id)} className={toggle(machine === m.id)}>{m.name}</button>)}
          <label className="relative ml-auto">
            <ScanLine size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-stone-500" />
            <input aria-label="Scan or type a batch or lot number" placeholder="Scan batch, dye lot or lot" value={scan} onChange={e => setScan(e.target.value)} onFocus={e => e.target.select()}
              className={`${controlInset} h-11 w-64 pl-9 text-[15px]`} />
          </label>
        </div>
      </div>

      <WaitingWeights nameOf={id => all.find(b => b.id === id)?.batchNo ?? "a batch"} onSent={names => { say(`Weights sent: ${names.join(", ")}.`); setTick(x => x + 1); }} />

      <div className="flex-1 overflow-y-auto px-6 py-4">
        {rows === null ? <p className="text-[13px] text-stone-500">Loading…</p> : shown.length === 0 ? (
          <p className="text-[15px] text-stone-400">{code ? "Nothing at this station matches that number." : "Nothing is waiting at this station."}</p>
        ) : (
          <div className="grid gap-3 lg:grid-cols-2 2xl:grid-cols-3">
            {shown.map(b => {
              const due = dueState(b.promisedDate, today);
              return (
                <div key={b.id} className="rounded-lg border border-stone-800 bg-card p-4 space-y-3">
                  <div className="flex items-baseline justify-between gap-3">
                    <span><span className="font-mono text-[20px] font-semibold text-stone-100">{b.batchNo}</span>{b.dyeLotNo && <span className="ml-2 text-[15px] text-stone-300">Dye lot {b.dyeLotNo}</span>}</span>
                    <span className={`text-[13px] font-semibold ${b.status === "Running" ? "text-sky-400" : b.quality === "Hold" ? "text-amber-400" : "text-stone-500"}`}>{b.quality === "Hold" ? "On hold" : b.status === "Running" ? (b.drainedAt ? "Drained" : "In the bath") : b.status}</span>
                  </div>
                  <div className="text-[20px] font-semibold text-stone-100 leading-tight">{b.shade ? <ShadeName name={b.shade} colour={b.colour} depth={b.depth} size={22} /> : <span className="text-stone-500">No colour recorded</span>}</div>
                  <div className="text-[13px] text-stone-400">
                    {b.ownerName ?? "Our own stock"} · {b.sources.map(s => s.itemName).filter((v, i, a) => a.indexOf(v) === i).join(", ")}
                    <br />{fmt.weight(b.plannedQty)} {b.loadUom ?? ""}{b.rollCount ? ` · ${b.rollCount} roll${b.rollCount === 1 ? "" : "s"}` : ""} · {b.machine}
                    <br />Lot {b.sources.map(s => s.lotNo).join(", ")}
                  </div>
                  <div className="text-[13px]">
                    {b.plannedStart && <span className="text-stone-400 mr-3">Planned {formatDateShort(b.plannedStart)}</span>}
                    {b.promisedDate && <span className={b.status !== "Done" && due === "late" ? "text-rose-400 font-semibold" : due === "soon" ? "text-amber-400" : "text-stone-400"}>Due {formatDateShort(b.promisedDate)}</span>}
                  </div>

                  {(station === "kitchen" || station === "machine") && b.status === "Planned" && b.formula && (
                    <p className={`text-[15px] font-semibold ${b.weighed ? "text-emerald-400" : "text-amber-400"}`}>{b.weighed ? "Dyes and chemicals weighed" : "Not weighed yet"}</p>
                  )}

                  {station === "kitchen" && (b.formula ? (
                    <div className="flex gap-2 items-center flex-wrap">
                      <button onClick={() => setWeighing(b)} className={`${big} ${b.weighed ? "bg-stone-800 text-stone-200 ring-1 ring-stone-700 hover:bg-stone-700" : "bg-emerald-600 text-white hover:bg-emerald-500"}`}>{b.weighed ? "Change the weights" : "Weigh ingredients"}</button>
                      <a href={`/print/weigh-out/${b.id}`} target="_blank" rel="noopener noreferrer" className="text-[13px] text-sky-400 hover:underline">{b.formula.code} v{b.formula.version} · print sheet</a>
                    </div>
                  ) : <p className="text-[13px] text-amber-400">No formula chosen yet. Choose it on Machine Batches.</p>)}

                  {station === "machine" && (
                    b.status === "Running" && b.dyeLotId
                      ? <p className="text-[13px] text-stone-400">The dye master checks the colour next. The machine is free once the bath is drained.</p>
                      : <button disabled={busy === b.id} onClick={() => (b.status === "Running" ? setFinishing(b) : start(b))}
                          className={`${big} w-full text-white ${b.status === "Running" ? "bg-sky-600 hover:bg-sky-500" : "bg-emerald-600 hover:bg-emerald-500"}`}>
                          {b.status === "Running" ? "Finish batch" : "Start batch"}
                        </button>
                  )}

                  {(station === "shade" || station === "finishing") && (
                    <button onClick={() => (b.dyeLotId ? setWorking(b.id) : setFinishing(b))} className={`${big} w-full text-white bg-emerald-600 hover:bg-emerald-500`}>
                      {station === "shade" ? "Check the colour" : "Record finishing steps"}
                    </button>
                  )}

                  {station === "inspection" && <CheckRow busy={busy === b.id} onCheck={(name, result, value) => check(b, name, result, value)} />}
                </div>
              );
            })}
          </div>
        )}
      </div>
      {working && <FinishingDrawer batchId={working} onClose={() => { setWorking(null); setTick(x => x + 1); }} />}
      {starting && <PreflightDrawer batchId={starting} onClose={() => setStarting(null)} onStarted={msg => { setStarting(null); say(msg, "success"); setTick(x => x + 1); }} />}

      {finishing && <FinishLoadDrawer load={finishing} onClose={() => setFinishing(null)} onDone={(msg, warn) => { setFinishing(null); say(msg, warn ? "error" : "success"); setTick(x => x + 1); }} />}
      {weighing && <WeighDrawer batch={weighing} onClose={() => { setWeighing(null); setTick(x => x + 1); }} />}
      {stopOpen && <StoppageDrawer machines={machines} onClose={() => setStopOpen(false)} onDone={() => { setStopOpen(false); say("Stoppage recorded."); }} />}
      <Toast toast={toast} onClose={() => setToast(null)} />
    </div>
  );
}

function CheckRow({ busy, onCheck }: { busy: boolean; onCheck: (name: string, result: "Pass" | "Hold" | "Fail", value: string) => void }) {
  const [name, setName] = useState<string>(SUGGESTED_CHECKS[0] ?? "Appearance");
  const [value, setValue] = useState("");
  return (
    <div className="space-y-2">
      <div className="grid grid-cols-2 gap-2">
        <input aria-label="What was checked" list="floor-checks" className={`${controlInset} h-11`} value={name} onChange={e => setName(e.target.value)} />
        <input aria-label="Measured value" placeholder="Measured (optional)" className={`${controlInset} h-11`} value={value} onChange={e => setValue(e.target.value)} />
        <datalist id="floor-checks">{SUGGESTED_CHECKS.map(n => <option key={n} value={n} />)}</datalist>
      </div>
      <div className="grid grid-cols-3 gap-2">
        {([["Pass", "bg-emerald-600 hover:bg-emerald-500"], ["Hold", "bg-amber-600 hover:bg-amber-500"], ["Fail", "bg-rose-600 hover:bg-rose-500"]] as const).map(([r, tone]) => (
          <button key={r} disabled={busy || !name.trim()} onClick={() => onCheck(name.trim(), r, value.trim())} className={`${big} text-white ${tone}`}>{r}</button>
        ))}
      </div>
    </div>
  );
}

/** The same weighing screen the batch details use, on its own for the dye kitchen. */
function WeighDrawer({ batch, onClose }: { batch: Batch; onClose: () => void }) {
  const [lines, setLines] = useState<IngredientLine[] | null>(null);
  const [consumed, setConsumed] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const url = `/api/production/batches/${batch.id}/ingredients`;

  async function load() {
    const r = await fetch(url).catch(() => null);
    if (!r) return setErr("No internet. Open this batch again when it returns.");
    const d = await r.json().catch(() => null);
    if (!r.ok || !d) return setErr(d?.error || "Could not load the ingredients.");
    setConsumed(!!d.consumed); setLines(d.lines ?? []);
  }
  useEffect(() => { load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [batch.id]);

  async function call(to: string, method: string, body?: unknown) {
    setErr(null);
    const r = await fetch(to, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) { setErr(d?.error || "That did not work."); return null; }
    return d;
  }

  return (
    <Drawer title={`Weigh ${batch.batchNo ?? "batch"}`} size="2xl" onClose={onClose}
      subtitle={`${batch.formula ? `${batch.formula.code} v${batch.formula.version} · ${batch.formula.name} · ` : ""}${fmt.weight(batch.plannedQty)} ${batch.loadUom ?? ""} on ${batch.machine}`}
      footer={<div className="flex items-center justify-between gap-3 px-5 py-3"><span className="text-[12px] text-rose-400">{err}</span><Button variant="ghost" onClick={onClose}>Close</Button></div>}>
      {lines === null ? <p className="text-[13px] text-stone-500">{err ?? "Loading…"}</p>
        : consumed ? <p className="text-[13px] text-emerald-400">The ingredients for this batch have already been used up.</p>
        : <WeighIngredients id={batch.id} lines={lines} call={call} onSaved={load} />}
    </Drawer>
  );
}
