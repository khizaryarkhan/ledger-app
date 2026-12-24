"use client";

/**
 * Plan machine loads for one or more lots: pick a machine, see how the quantity splits against its largest and
 * smallest load, edit it, then save. A load may take pieces of several lots (tick several first) and a lot may
 * feed several loads. Planning moves no stock and posts nothing; it only holds the quantity.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { Plus, Trash2, AlertTriangle } from "lucide-react";
import { Drawer, DrawerFooter, Field, SelectField, controlInset } from "@/components/form-kit";
import { fmt } from "@/lib/format";
import { checkLoads } from "@/lib/dyeing/split";

export type PlanLot = { id: string; lotNo: string | null; itemName: string; baseUom: string | null; remaining: number; ownerName?: string | null };
type Machine = { id: string; name: string; status: string; maxLoad: number | null; minLoad: number | null; loadUom: string | null; parallelUnits: number };
type Row = { qty: string; workCentreId: string; plannedStart: string; lotId: string | null; rollIds?: string[]; weights?: number[] };
type Mode = "even" | "fill" | "apart";
const MODES: { id: Mode; label: string; hint: string }[] = [
  { id: "even", label: "Even batches", hint: "Combine the lots and split into the fewest, evenly sized batches." },
  { id: "fill", label: "Full batches first", hint: "Fill the machine to its largest batch, then one remainder." },
  { id: "apart", label: "Keep each lot apart", hint: "Each lot runs on its own batches and never shares one." },
];

export function LoadsDrawer({ lots, onClose, onDone }: { lots: PlanLot[]; onClose: () => void; onDone: (summary: string) => void }) {
  const [machines, setMachines] = useState<Machine[] | null>(null);
  const [machineId, setMachineId] = useState("");
  const [mode, setMode] = useState<Mode>("even");
  const [rows, setRows] = useState<Row[]>([]);
  const [free, setFree] = useState<number | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [byRolls, setByRolls] = useState(false);   // lots listed roll by roll: batches are whole rolls

  const ids = useMemo(() => lots.map(l => l.id), [lots]);
  const uom = lots[0]?.baseUom ?? "";
  const byId = useMemo(() => new Map((machines ?? []).map(m => [m.id, m])), [machines]);

  useEffect(() => {
    fetch("/api/production/work-centres").then(r => r.json()).then((d: Machine[]) => {
      const active = (Array.isArray(d) ? d : []).filter(m => m.status === "Active");
      setMachines(active);
      const first = active.find(m => m.maxLoad) ?? active[0];
      if (first) { setMachineId(first.id); void suggest(first.id); } else setErr("Add a machine (work centre) first.");
    }).catch(() => setErr("Could not load machines."));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Only the latest request may fill the form: a slower, older answer for another machine is dropped.
  const latest = useRef(0);
  async function suggest(wc: string, m: Mode = mode) {
    const mine = ++latest.current;
    setBusy(true); setErr(null);
    try {
      const res = await fetch("/api/production/batches/suggest", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ lotIds: ids, workCentreId: wc, mode: m }) });
      const d = await res.json();
      if (mine !== latest.current) return;
      if (!res.ok) throw new Error(d?.error || "Could not work out the split");
      setFree(d.total); setWarnings(d.warnings ?? []);
      const lotFor: (string | null)[] = d.loadLots ?? [];
      setByRolls(!!d.byRolls);
      setRows((d.loads as number[]).map((q, i) => ({ qty: String(q), workCentreId: wc, plannedStart: "", lotId: lotFor[i] ?? null, ...(d.rollLoads?.[i] ?? {}) })));
    } catch (e: any) { if (mine === latest.current) { setErr(e.message); setRows([]); } } finally { if (mine === latest.current) setBusy(false); }
  }

  const set = (i: number, p: Partial<Row>) => setRows(rs => rs.map((r, k) => k === i ? { ...r, ...p } : r));
  const planned = rows.reduce((s, r) => s + (Number(r.qty) || 0), 0);
  const unplanned = free == null ? 0 : Math.round((free - planned) * 1e6) / 1e6;

  const check = useMemo(() => checkLoads(planned, rows.map((r, i) => {
    const m = byId.get(r.workCentreId);
    return { qty: Number(r.qty) || 0, limits: { max: m?.maxLoad ?? null, min: m?.minLoad ?? null }, label: `Batch ${i + 1}${m ? ` (${m.name})` : ""}` };
  })), [rows, byId, planned]);

  async function save() {
    if (saving || busy) return;   // a fast double click must not post the plan twice
    if (check.errors.length) { setErr(check.errors[0]); return; }
    if (free != null && planned > free + 1e-6) { setErr(`Only ${fmt.qty(free)} ${uom} is free in these lots.`); return; }
    setSaving(true); setErr(null);
    try {
      const res = await fetch("/api/production/batches", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ lotIds: ids, loads: rows.map(r => ({ workCentreId: r.workCentreId, qty: Number(r.qty), plannedStart: r.plannedStart || null, lotId: r.lotId, rollIds: r.rollIds })) }) });
      const d = await res.json();
      if (!res.ok) throw new Error(d?.error || "Could not plan the batches");
      onDone(`${d.loads.length} batch${d.loads.length === 1 ? "" : "es"} planned: ${d.loads.map((l: any) => l.batchNo).join(", ")}.`);
    } catch (e: any) { setErr(e.message); } finally { setSaving(false); }
  }

  const title = lots.length === 1 ? `Plan batches for lot ${lots[0].lotNo ?? ""}` : `Plan batches for ${lots.length} lots`;
  return (
    <Drawer title={title} size="lg" onClose={onClose}
      subtitle={`${lots.map(l => `${l.itemName} ${l.lotNo ?? ""}`).join(" · ")}${free != null ? ` · ${fmt.qty(free)} ${uom} free` : ""}. Planning holds the quantity; nothing is moved or posted.`}
      footer={<DrawerFooter saving={saving} onClose={onClose} onSave={save} saveLabel="Plan batches" err={err} saveDisabled={!rows.length || busy} />}>
      <div className="space-y-5">
        <Field label="Machine" hint="The suggestion respects this machine's largest and smallest batch. You can change any batch below.">
          <SelectField inset value={machineId} disabled={!machines?.length} onChange={e => { setMachineId(e.target.value); void suggest(e.target.value); }}>
            {(machines ?? []).map(m => (
              <option key={m.id} value={m.id}>{m.name}{m.maxLoad ? ` · up to ${fmt.qty(m.maxLoad)} ${m.loadUom ?? uom}` : " · no limit set"}</option>
            ))}
          </SelectField>
        </Field>

        {lots.length > 1 && (
          <Field label="How to combine the lots" hint={MODES.find(x => x.id === mode)?.hint}>
            <div className="flex gap-1.5 flex-wrap">
              {MODES.map(x => (
                <button key={x.id} type="button" disabled={busy}
                  onClick={() => { setMode(x.id); if (machineId) void suggest(machineId, x.id); }}
                  className={`px-2.5 py-1 rounded-lg text-[12px] ${mode === x.id ? "bg-stone-700 text-stone-100" : "bg-stone-800 text-stone-400 hover:text-stone-200"}`}>{x.label}</button>
              ))}
            </div>
          </Field>
        )}

        {warnings.map((w, i) => (
          <p key={i} className="flex gap-2 text-[12px] text-amber-400"><AlertTriangle size={14} className="shrink-0 mt-0.5" />{w}</p>
        ))}

        <div className="space-y-2">
          {busy && <p className="text-[12px] text-stone-500">Working out the split…</p>}
          {rows.map((r, i) => (
            <div key={i} className="grid grid-cols-[1fr_1.4fr_1fr_auto] gap-3 items-end">
              <Field label={i === 0 ? `Batch ${uom ? `(${uom})` : ""}` : undefined}
                hint={r.weights ? `${r.weights.length} roll${r.weights.length === 1 ? "" : "s"}: ${r.weights.map(w => fmt.qty(w)).join(", ")}` : r.lotId ? `Lot ${lots.find(l => l.id === r.lotId)?.lotNo ?? ""} only` : undefined}>
                <input inputMode="decimal" className={controlInset} value={r.qty} readOnly={byRolls} onChange={e => set(i, { qty: e.target.value })} />
              </Field>
              <Field label={i === 0 ? "Machine" : undefined}>
                <SelectField inset value={r.workCentreId} onChange={e => set(i, { workCentreId: e.target.value })}>
                  {(machines ?? []).map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
                </SelectField>
              </Field>
              <Field label={i === 0 ? "Planned day" : undefined}>
                <input type="date" className={controlInset} value={r.plannedStart} onChange={e => set(i, { plannedStart: e.target.value })} />
              </Field>
              <button type="button" onClick={() => setRows(rs => rs.filter((_, k) => k !== i))} className="p-2 text-stone-500 hover:text-rose-400" aria-label="Remove this batch"><Trash2 size={14} /></button>
            </div>
          ))}
          {byRolls && <p className="text-[12px] text-stone-500">These lots are listed roll by roll, so each batch is a group of whole rolls. Remove a batch to leave its rolls for later.</p>}
          {!busy && machineId && !byRolls && (
            <button type="button" onClick={() => setRows(rs => [...rs, { qty: unplanned > 0 ? String(unplanned) : "", workCentreId: machineId, plannedStart: "", lotId: null }])}
              className="flex items-center gap-1.5 text-[13px] text-stone-300 hover:text-white"><Plus size={14} /> Add a batch</button>
          )}
        </div>

        {check.errors.map((e, i) => <p key={`e${i}`} className="text-[12px] text-rose-400">{e}</p>)}
        {check.warnings.map((w, i) => <p key={`w${i}`} className="text-[12px] text-amber-400">{w}</p>)}
        <p className={`text-[12px] ${unplanned < -1e-6 ? "text-rose-400" : "text-stone-500"}`}>
          Planning {fmt.qty(planned)} {uom}.{" "}
          {unplanned < -1e-6 ? "That is more than is free." : unplanned > 1e-6 ? `${fmt.qty(unplanned)} ${uom} stays unplanned.` : "Everything free in these lots is planned."}
        </p>
      </div>
    </Drawer>
  );
}
