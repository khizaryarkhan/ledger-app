"use client";

/** Plan the machine batches of a dye lot: suggest a split, adjust it, save. Planning moves no stock. */

import { useEffect, useMemo, useRef, useState } from "react";
import { Plus, Trash2, AlertTriangle, Wand2 } from "lucide-react";
import { Drawer, DrawerFooter, Field, SelectField, controlInset, CalcInput } from "@/components/form-kit";
import { Button } from "@/components/ui";
import { fmt, formatDateShort, localToday } from "@/lib/format";
import { batchPlanError, kg2, kgForRolls, shadeWarnings, suggestBatches, unbatched, type PlanLine } from "@/lib/dyeing/dye-lot";

type Machine = { id: string; name: string; status: string; maxLoad: number | null; minLoad: number | null; liquorRatio: number | null; steps: string[] | null };
type Formula = { id: string; code: string; version: number; name: string; partyId: string | null; mediumRatio: number | null };
/** What planning these batches needs to know besides the goods: the last formula used for this colour, and how full each machine's days are. */
type Hints = { formulaId: string | null; formulaFrom: string | null; expectedDate: string | null; days: { machineId: string; day: string; booked: number; available: number | null; cycle: number }[] };
type Cell = { rolls: string; kg: string };
type Row = { workCentreId: string; plannedStart: string; ratio: string; formulaId: string; cells: Record<string, Cell> };

export function BatchDrawer({ lotId, lotNo, partyId, lines, onClose, onDone }: {
  lotId: string; lotNo: string; partyId: string; lines: PlanLine[]; onClose: () => void; onDone: (message: string) => void;
}) {
  const [machines, setMachines] = useState<Machine[] | null>(null);
  const [formulas, setFormulas] = useState<Formula[]>([]);
  const [machineId, setMachineId] = useState("");
  const [rows, setRows] = useState<Row[]>([]);
  const [hints, setHints] = useState<Hints | null>(null);
  const known = useRef<Hints | null>(null);   // the machines and the hints load side by side, in either order
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const open = useMemo(() => lines.filter(l => l.kg > 0), [lines]);
  const byId = useMemo(() => new Map((machines ?? []).map(m => [m.id, m])), [machines]);

  const rowFor = (workCentreId: string, shares: { key: string; rolls: number | null; kg: number }[]): Row => ({
    workCentreId, plannedStart: "", ratio: "", formulaId: "",
    cells: Object.fromEntries(shares.map(s => [s.key, { rolls: s.rolls == null ? "" : String(s.rolls), kg: String(s.kg) }])),
  });

  /** The first day from today on which this machine still has room for one more batch, counting the ones already placed here. */
  function firstFree(wc: string, taken: string[], h: Hints | null): string {
    const cycle = h?.days.find(d => d.machineId === wc)?.cycle ?? 0;
    const free = h?.days.find(d => d.machineId === wc && d.available != null && cycle > 0 && d.booked + cycle * (taken.filter(t => t === `${wc}|${d.day}`).length + 1) <= d.available + 1e-9);
    return free?.day ?? "";
  }
  /** Fills what was left empty, never what someone chose. */
  function withHints(rs: Row[], h: Hints | null): Row[] {
    const taken = rs.filter(r => r.plannedStart).map(r => `${r.workCentreId}|${r.plannedStart}`);
    return rs.map(r => {
      const day = r.plannedStart || firstFree(r.workCentreId, taken, h);
      if (day && !r.plannedStart) taken.push(`${r.workCentreId}|${day}`);
      return { ...r, plannedStart: day, formulaId: r.formulaId || h?.formulaId || "" };
    });
  }

  function suggest(wc: string, all: Machine[] = machines ?? []) {
    const m = all.find(x => x.id === wc);
    const got = suggestBatches(open, { max: m?.maxLoad ?? null, min: m?.minLoad ?? null });
    setErr(null);
    setRows(withHints(got.batches.map(b => rowFor(wc, b.shares)), known.current));
  }

  useEffect(() => {
    fetch("/api/production/work-centres").then(r => r.json()).then((d: Machine[]) => {
      const active = (Array.isArray(d) ? d : []).filter(m => m.status === "Active" && (!m.steps?.length || m.steps.includes("dye")));
      setMachines(active);
      const first = active.find(m => m.maxLoad) ?? active[0];
      if (!first) { setErr("Add a machine (work centre) first."); return; }
      setMachineId(first.id); suggest(first.id, active);
    }).catch(() => setErr("Could not load machines."));
    fetch(`/api/customer-stock/dye-lots/${lotId}/batches?today=${localToday()}&tz=${new Date().getTimezoneOffset()}`).then(r => (r.ok ? r.json() : null))
      .then((h: Hints | null) => { if (h) { known.current = h; setHints(h); setRows(rs => withHints(rs, h)); } }).catch(() => {});
    fetch("/api/production/formulas?status=Approved").then(r => r.json())
      .then(d => setFormulas((Array.isArray(d) ? d : []).filter((f: Formula) => !f.partyId || f.partyId === partyId))).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const set = (i: number, p: Partial<Row>) => setRows(rs => rs.map((r, k) => (k === i ? { ...r, ...p } : r)));
  const setCell = (i: number, key: string, p: Partial<Cell>) => setRows(rs => rs.map((r, k) =>
    (k === i ? { ...r, cells: { ...r.cells, [key]: { rolls: r.cells[key]?.rolls ?? "", kg: r.cells[key]?.kg ?? "", ...p } } } : r)));

  // What would be saved. A listed line's kg always comes from its rolls, in order.
  const plan = useMemo(() => {
    const listed = new Map(open.filter(l => l.weights).map(l => [l.key, kgForRolls(l, rows.map(r => Math.max(0, Math.floor(Number(r.cells[l.key]?.rolls) || 0))))]));
    return rows.map((r, i) => ({
      shares: open.map(l => {
        const c = r.cells[l.key];
        const rolls = l.rolls == null ? null : Math.floor(Number(c?.rolls) || 0);
        return { key: l.key, rolls, kg: listed.get(l.key)?.[i] ?? kg2(Number(c?.kg) || 0) };
      }).filter(s => s.kg > 0 || (s.rolls ?? 0) > 0),
    }));
  }, [rows, open]);
  const left = unbatched(open, plan);
  const ratioOf = (r: Row) => Number(r.ratio) || byId.get(r.workCentreId)?.liquorRatio || formulas.find(f => f.id === r.formulaId)?.mediumRatio || null;
  const total = (i: number) => kg2(plan[i].shares.reduce((s, x) => s + x.kg, 0));
  const warnings = shadeWarnings(open, plan.map((p, i) => ({ ...p, machine: rows[i].workCentreId, ratio: ratioOf(rows[i]) })));

  /** What is wrong with the day chosen for a batch, if anything. It warns; the planner decides. */
  function dayNote(i: number): string | null {
    const r = rows[i];
    if (!r.plannedStart) return null;
    if (hints?.expectedDate && r.plannedStart > hints.expectedDate) return `After the Expected Completion Date, ${formatDateShort(hints.expectedDate)}.`;
    const d = hints?.days.find(x => x.machineId === r.workCentreId && x.day === r.plannedStart);
    if (!d || d.available == null || !d.cycle) return null;
    const hours = d.booked + d.cycle * rows.filter(x => x.workCentreId === r.workCentreId && x.plannedStart === r.plannedStart).length;
    return hours > d.available + 1e-9 ? `Over-booked: ${fmt.qty(hours)} hours that day, and the machine has ${fmt.qty(d.available)}.` : null;
  }

  async function save() {
    if (saving) return;
    const why = batchPlanError(open, plan);
    if (why) { setErr(why); return; }
    setSaving(true); setErr(null);
    try {
      const res = await fetch(`/api/customer-stock/dye-lots/${lotId}/batches`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ batches: rows.map((r, i) => ({ workCentreId: r.workCentreId, plannedStart: r.plannedStart || null, liquorRatio: r.ratio || null, formulaId: r.formulaId || null, shares: plan[i].shares.map(s => ({ lotId: s.key, rolls: s.rolls, kg: s.kg })) })) }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d?.error || "Could not plan the batches");
      onDone(d.notes?.length ? `Batches planned. ${d.notes.join(" ")}` : "Batches planned");
    } catch (e: any) { setErr(e.message); setSaving(false); }
  }

  return (
    <Drawer size="2xl" title={`Plan batches · dye lot ${lotNo}`} onClose={onClose}
      footer={<DrawerFooter saving={saving} onClose={onClose} onSave={save} saveLabel="Save batches" err={err} />}>
      <div className="space-y-4">
        <div className="flex items-end gap-3">
          <Field label="Machine for the suggestion" className="flex-1">
            <SelectField inset value={machineId} onChange={e => { setMachineId(e.target.value); suggest(e.target.value); }}>
              {(machines ?? []).map(m => <option key={m.id} value={m.id}>{m.name}{m.maxLoad ? ` (max ${fmt.qty(m.maxLoad)} kg)` : ""}</option>)}
            </SelectField>
          </Field>
          <Button icon={Wand2} onClick={() => suggest(machineId)}>Suggest batches</Button>
        </div>

        <div className="rounded-lg border border-stone-800 p-3 text-[12px]">
          <p className="text-stone-400 mb-1">Unbatched</p>
          {open.map((l, i) => {
            const u = left[i];
            return (
              <p key={l.key} className={u.kg < 0 || (u.rolls ?? 0) < 0 ? "text-rose-400" : "text-stone-200"}>
                {l.label}: {u.rolls != null ? `${u.rolls} rolls / ` : ""}{fmt.qty(u.kg)} kg
              </p>
            );
          })}
        </div>

        {warnings.map(w => <p key={w} className="flex items-start gap-2 text-[12px] text-amber-400"><AlertTriangle size={13} className="mt-0.5 flex-shrink-0" /> {w}</p>)}

        {rows.map((r, i) => {
          const m = byId.get(r.workCentreId), ratio = ratioOf(r), kg = total(i);
          return (
            <div key={i} className="rounded-lg border border-stone-800 p-3 space-y-3">
              <div className="flex items-center justify-between">
                <p className="text-[13px] font-medium text-stone-100">
                  Batch {i + 1} <span className="font-normal text-stone-400">· {fmt.qty(kg)} kg{m?.maxLoad ? ` · ${Math.round((kg / m.maxLoad) * 100)}% full` : ""}{ratio ? ` · 1:${fmt.qty(ratio)} · ${fmt.qty(Math.round(kg * ratio))} L` : ""}</span>
                </p>
                <button type="button" title="Remove this batch" onClick={() => setRows(rs => rs.filter((_, k) => k !== i))}
                  className="p-1.5 rounded-md text-stone-500 hover:text-rose-400 hover:bg-stone-800"><Trash2 size={14} /></button>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <Field label="Machine">
                  <SelectField inset value={r.workCentreId} onChange={e => set(i, { workCentreId: e.target.value })}>
                    {(machines ?? []).map(x => <option key={x.id} value={x.id}>{x.name}</option>)}
                  </SelectField>
                </Field>
                <Field label="Planned date" hint={dayNote(i) ? <span className="text-amber-400">{dayNote(i)}</span> : undefined}><input type="date" className={controlInset} value={r.plannedStart} onChange={e => set(i, { plannedStart: e.target.value })} /></Field>
                <Field label="Liquor ratio" hint={m?.liquorRatio ? `Machine: 1:${fmt.qty(m.liquorRatio)}` : "Empty uses the formula's"}>
                  <input inputMode="decimal" className={controlInset} value={r.ratio} placeholder={ratio ? String(ratio) : ""} onChange={e => set(i, { ratio: e.target.value })} />
                </Field>
                <Field label="Formula" hint={hints?.formulaFrom && r.formulaId === hints.formulaId ? `Last used for this colour, on ${hints.formulaFrom}` : undefined}>
                  <SelectField inset value={r.formulaId} onChange={e => set(i, { formulaId: e.target.value })}>
                    <option value="">None yet</option>
                    {formulas.map(f => <option key={f.id} value={f.id}>{f.code} v{f.version} · {f.name}</option>)}
                  </SelectField>
                </Field>
              </div>
              <table className="w-full text-[13px]">
                <thead><tr className="text-[12px] text-stone-400"><th className="text-left font-medium py-1">Line</th><th className="text-right font-medium w-24">Rolls</th><th className="text-right font-medium w-32">Kg</th></tr></thead>
                <tbody>
                  {open.map(l => (
                    <tr key={l.key}>
                      <td className="py-1 text-stone-200">{l.label}</td>
                      <td>{l.rolls != null && <input inputMode="numeric" aria-label={`Batch ${i + 1} ${l.label} rolls`} className={`${controlInset} text-right`} value={r.cells[l.key]?.rolls ?? ""} onChange={e => setCell(i, l.key, { rolls: e.target.value })} />}</td>
                      <td className="pl-2">
                        {l.weights
                          ? <p className="text-right tabular-nums text-stone-300">{fmt.qty(plan[i].shares.find(s => s.key === l.key)?.kg ?? 0)}</p>
                          : <CalcInput className={`${controlInset} text-right`} value={r.cells[l.key]?.kg ?? ""} onChange={v => setCell(i, l.key, { kg: v })} />}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        })}
        <button type="button" onClick={() => setRows(rs => [...rs, rowFor(machineId, [])])} disabled={!machineId}
          className="flex items-center gap-1.5 text-[13px] text-stone-400 hover:text-stone-100"><Plus size={14} /> Add a batch</button>
      </div>
    </Drawer>
  );
}
