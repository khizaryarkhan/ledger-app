"use client";

/** Goods sent back to be worked again: what came back, whose fault, what is still waiting for a batch. */

import { useEffect, useState } from "react";
import { Undo2 } from "lucide-react";
import { Drawer, DrawerFooter, Field, SelectField, control, controlInset, th, t } from "@/components/form-kit";
import { ReworkDrawer } from "@/components/customer-stock/rework-drawer";
import { uploadGatePassPhoto } from "@/components/customer-stock/gate-pass-photo";
import { Button, Toast } from "@/components/ui";
import { askConfirm } from "@/lib/dialogs";
import { fmt, formatDateShort, localToday } from "@/lib/format";
import { REWORK_FAULTS, REWORK_WORK } from "@/lib/dyeing/rework";

type Line = {
  id: string; lotNo: string | null; sourceLotNo: string | null; itemName: string; shade: string | null; noOriginal: boolean;
  weight: number; rolls: number | null; reason: string; fault: string; work: string; charge: boolean; over: number; overReason: string | null;
  pending: number; batches: { no: string | null; status: string }[];
};
type Return = { id: string; receiptNo: string | null; receivedDate: string; gatePassNo: string | null; expectedDate: string | null; status: string; partyName: string; photoName: string | null; lines: Line[] };

const send = async (url: string, method: string, body?: unknown) => {
  const res = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const d = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(d?.error || "Could not save");
  return d;
};

export function ReworkReturnsPage() {
  const [rows, setRows] = useState<Return[] | null>(null);
  const [adding, setAdding] = useState(false);
  const [planning, setPlanning] = useState<Line | null>(null);
  const [toast, setToast] = useState<{ message: string; type: string } | null>(null);
  const say = (message: string, type = "success") => setToast({ message, type });

  async function load() {
    try { setRows((await send("/api/customer-stock/rework", "GET")).returns); }
    catch (e: any) { setRows([]); say(e.message, "error"); }
  }
  useEffect(() => { load(); }, []);

  async function act(fn: () => Promise<unknown>, done: string) {
    try { await fn(); say(done); await load(); } catch (e: any) { say(e.message, "error"); }
  }
  async function voidIt(r: Return) {
    if (!await askConfirm(`Void return ${r.receiptNo ?? ""} from ${r.partyName}? This only works while the goods are untouched.`)) return;
    act(() => send(`/api/customer-stock/rework/${r.id}`, "DELETE"), "Return voided");
  }

  return (
    <div className="flex flex-col h-[calc(100vh-44px)]">
      <div className="px-6 py-4 border-b border-stone-800 bg-stone-950 flex-shrink-0 flex items-start gap-4">
        <div>
          <h1 className="text-[20px] font-semibold text-white tracking-tight">Rework returns</h1>
          <p className="text-[13px] text-stone-400 mt-0.5">Goods customers sent back after delivery. They go back on their original lot and are reworked in their own batches.</p>
        </div>
        <div className="ml-auto"><Button icon={Undo2} onClick={() => setAdding(true)}>Record return</Button></div>
      </div>
      <div className="flex-1 overflow-y-auto px-6 py-4 space-y-4">
        {!rows ? <p className="text-[13px] text-stone-500">Loading…</p> : rows.length === 0 ? <p className={t.secondary}>Nothing has come back.</p> : rows.map(r => (
          <div key={r.id} className="rounded-lg border border-stone-800">
            <div className="flex flex-wrap items-center gap-3 px-3 py-2 border-b border-stone-800 text-[13px]">
              <span className="font-mono text-stone-200">{r.receiptNo}</span>
              <span className="text-stone-200">{r.partyName}</span>
              <span className="text-stone-500">Gate pass {r.gatePassNo} · received {formatDateShort(r.receivedDate)}{r.expectedDate ? ` · Expected Completion Date ${formatDateShort(r.expectedDate)}` : ""}</span>
              <span className="ml-auto" />
              {r.photoName ? <a href={`/api/customer-stock/${r.id}/photo`} target="_blank" rel="noopener noreferrer" className="text-[12px] text-sky-400 hover:underline">Photo</a> : r.status !== "Void" && (
                <label className="text-[12px] text-stone-500 hover:text-stone-200 cursor-pointer">Add photo
                  <input type="file" accept="image/*,application/pdf" className="hidden" onChange={e => { const f = e.target.files?.[0]; if (f) act(() => uploadGatePassPhoto(r.id, f), "Photo saved"); }} />
                </label>
              )}
              {r.status === "Void" ? <span className="text-stone-500">Void</span> : <button className="text-[12px] text-stone-500 hover:text-rose-400" onClick={() => voidIt(r)}>Void</button>}
            </div>
            <table className="w-full text-[12px]">
              <thead><tr className="border-b border-stone-800">
                <th className={th}>Lot</th><th className={th}>Material and shade</th><th className={`${th} text-right`}>Returned kg</th><th className={th}>Reason and work</th><th className={th}>Fault</th><th className={th}>Rework batches</th>
              </tr></thead>
              <tbody>
                {r.lines.map(l => (
                  <tr key={l.id} className="border-b border-stone-800/60 last:border-0">
                    <td className="px-2.5 py-1.5 font-mono text-stone-300">{l.lotNo ?? "—"}<div className="font-sans text-[11px] text-stone-500">{l.sourceLotNo}{l.noOriginal ? " · no original" : ""}</div></td>
                    <td className="px-2.5 py-1.5 text-stone-200">{l.itemName}<div className="text-[11px] text-stone-500">{l.shade}</div></td>
                    <td className="px-2.5 py-1.5 text-right tabular-nums text-stone-100">{fmt.qty(l.weight)}{l.over ? <div className="text-[11px] text-amber-400" title={l.overReason ?? ""}>{fmt.qty(l.over)} over delivered</div> : null}</td>
                    <td className="px-2.5 py-1.5 text-stone-300">{l.reason}<div className="text-[11px] text-stone-500">{REWORK_WORK.find(w => w.value === l.work)?.label}</div></td>
                    <td className="px-2.5 py-1.5">
                      <select aria-label="Whose fault" className={`${control} h-8 text-[12px]`} value={l.fault} disabled={r.status === "Void"}
                        onChange={e => act(() => send(`/api/customer-stock/rework/lines/${l.id}`, "PATCH", { fault: e.target.value, charge: e.target.value === "exporter" && l.charge }), "Saved")}>
                        {REWORK_FAULTS.map(f => <option key={f.value} value={f.value}>{f.label}</option>)}
                      </select>
                      {l.fault === "exporter" && (
                        <label className="flex items-center gap-1.5 mt-1 text-[11px] text-stone-400">
                          <input type="checkbox" checked={l.charge} disabled={r.status === "Void"} onChange={e => act(() => send(`/api/customer-stock/rework/lines/${l.id}`, "PATCH", { fault: l.fault, charge: e.target.checked }), "Saved")} /> To be charged
                        </label>
                      )}
                    </td>
                    <td className="px-2.5 py-1.5 text-stone-300">
                      {l.batches.map(b => <div key={b.no}>{b.no} · {b.status}</div>)}
                      {l.pending > 0 && <button className="text-sky-400 hover:underline" onClick={() => setPlanning(l)}>Plan rework batch ({fmt.qty(l.pending)} kg)</button>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ))}
      </div>
      {adding && <ReworkDrawer onClose={() => setAdding(false)} onDone={m => { setAdding(false); say(m); load(); }} />}
      {planning && <PlanDrawer line={planning} onClose={() => setPlanning(null)} onDone={m => { setPlanning(null); say(m); load(); }} />}
      {toast && <Toast message={toast.message} type={toast.type as any} onClose={() => setToast(null)} />}
    </div>
  );
}

function PlanDrawer({ line, onClose, onDone }: { line: Line; onClose: () => void; onDone: (m: string) => void }) {
  const [machines, setMachines] = useState<{ id: string; name: string; status?: string }[]>([]);
  const [form, setForm] = useState({ workCentreId: "", qty: String(line.pending), plannedStart: localToday() });
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    fetch("/api/production/work-centres").then(r => r.json()).then(d => setMachines(Array.isArray(d) ? d.filter((m: { status?: string }) => m.status !== "Inactive") : [])).catch(() => setErr("Could not load machines."));
  }, []);
  async function save() {
    setSaving(true); setErr(null);
    try { const d = await send(`/api/customer-stock/rework/lines/${line.id}/batch`, "POST", form); onDone(`${d.batchNo} planned`); }
    catch (e: any) { setErr(e.message); } finally { setSaving(false); }
  }
  return (
    <Drawer title="Plan rework batch" subtitle={`Lot ${line.lotNo ?? ""} · ${line.itemName}`} onClose={onClose}
      footer={<DrawerFooter saving={saving} onClose={onClose} onSave={save} saveLabel="Plan batch" err={err} />}>
      <div className="space-y-3">
        <Field label="Machine" required>
          <SelectField inset value={form.workCentreId} onChange={e => setForm({ ...form, workCentreId: e.target.value })}>
            <option value="">Choose…</option>{machines.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
          </SelectField>
        </Field>
        <Field label="Quantity (kg)" required><input inputMode="decimal" className={controlInset} value={form.qty} onChange={e => setForm({ ...form, qty: e.target.value })} /></Field>
        <Field label="Planned day"><input type="date" className={controlInset} value={form.plannedStart} onChange={e => setForm({ ...form, plannedStart: e.target.value })} /></Field>
      </div>
    </Drawer>
  );
}
