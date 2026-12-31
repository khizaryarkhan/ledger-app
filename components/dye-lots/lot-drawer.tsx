"use client";

/** Make a dye lot from received lines, or add lines to one. Each line takes everything free until reduced. */

import { useEffect, useRef, useState } from "react";
import { Trash2 } from "lucide-react";
import { Drawer, DrawerFooter, Field, SelectField, controlInset, CalcInput } from "@/components/form-kit";
import { fmt } from "@/lib/format";
import { LAB_DIPS, LAB_DIP_LABELS, kg2 } from "@/lib/dyeing/dye-lot";
import { ProcessPicker } from "@/components/dye-lots/process-picker";
import { askedProcesses } from "@/lib/dyeing/receiving";
import { LAB_NEED_TEXT, startingDip } from "@/lib/dyeing/approval-gate";
import type { ReceivedLine } from "@/lib/dyeing/dye-lot-server";

export type ShadeOption = { id: string; partyId: string; name: string };
type Take = { line: ReceivedLine; rolls: string; kg: string; rollIds: string[] };

const takeAll = (line: ReceivedLine): Take => ({
  line, rolls: line.freeRolls == null ? "" : String(line.freeRolls), kg: String(line.freeKg), rollIds: line.rolls?.map(r => r.id) ?? [],
});

export function LotDrawer({ lines, free, shades, lot, onClose, onDone }: {
  lines: ReceivedLine[]; free: ReceivedLine[]; shades: ShadeOption[];
  /** Set when adding lines to an existing dye lot. */
  lot?: { id: string; dyeLotNo: string; partyId: string; shadeId: string };
  onClose: () => void; onDone: (id: string) => void;
}) {
  const [takes, setTakes] = useState<Take[]>(() => lines.map(takeAll));
  // Follows what the lines in the drawer ask for, until the user ticks something.
  const [picked, setProcesses] = useState<string[] | null>(null);
  const processes = picked ?? askedProcesses(takes.map(t => t.line.processes)) ?? [];
  const first = processes[0] ?? "";
  const [no, setNo] = useState("");
  const [expected, setExpected] = useState(() => lines.map(l => l.expectedDate).filter(Boolean).sort()[0] ?? "");
  // From the customer order these goods came against, or a colour approval covering them all, until someone chooses here.
  const held = takes.some(t => t.line.labNeed && t.line.approvalRule === "hold");
  const [pickedDip, setLabDip] = useState<string | null>(null);
  const labDip = pickedDip ?? (held ? "pending" : startingDip(takes.map(t => t.line.gate), "off", null)) ?? "";
  const [isSample, setIsSample] = useState(false);
  const [shadeId, setShadeId] = useState("");
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const typed = useRef(false);

  const partyId = lot?.partyId ?? takes[0]?.line.partyId;
  const lineShade = lot?.shadeId ?? takes.find(t => t.line.shadeId)?.line.shadeId ?? null;
  const more = free.filter(l => !takes.some(t => t.line.lotId === l.lotId) && (!partyId || l.partyId === partyId)
    && (!l.shadeId || !(lineShade || shadeId) || l.shadeId === (lineShade || shadeId)));

  // Suggest the next number for this process, without overwriting one the user typed.
  useEffect(() => {
    if (lot) return;
    let stale = false;
    fetch(`/api/customer-stock/dye-lots?suggest=${encodeURIComponent(first)}`).then(r => r.json())
      .then(d => { if (!stale && !typed.current) setNo(d?.next ?? ""); }).catch(() => {});
    return () => { stale = true; };
  }, [first, lot]);

  const set = (i: number, p: Partial<Take>) => setTakes(ts => ts.map((t, k) => (k === i ? { ...t, ...p } : t)));
  const tick = (i: number, rollId: string) => {
    const t = takes[i];
    const rollIds = t.rollIds.includes(rollId) ? t.rollIds.filter(x => x !== rollId) : [...t.rollIds, rollId];
    const picked = (t.line.rolls ?? []).filter(r => rollIds.includes(r.id));
    set(i, { rollIds, rolls: String(picked.length), kg: String(kg2(picked.reduce((s, r) => s + r.weight, 0))) });
  };
  const totalKg = kg2(takes.reduce((s, t) => s + (Number(t.kg) || 0), 0));
  const totalRolls = takes.reduce((s, t) => s + (Number(t.rolls) || 0), 0);

  async function save() {
    if (saving) return;
    setSaving(true); setErr(null);
    const payload = takes.map(t => ({ lotId: t.line.lotId, rolls: t.rolls === "" ? null : Number(t.rolls), kg: Number(t.kg), rollIds: t.rollIds }));
    try {
      const res = await fetch(lot ? `/api/customer-stock/dye-lots/${lot.id}` : "/api/customer-stock/dye-lots", {
        method: lot ? "PATCH" : "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(lot ? { lines: payload } : { dyeLotNo: no, processes, expectedDate: expected || null, labDip: labDip || null, isSample, shadeId: shadeId || null, lines: payload }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d?.error || "Could not save the dye lot");
      onDone(d.id);
    } catch (e: any) { setErr(e.message); setSaving(false); }
  }

  return (
    <Drawer size="2xl" title={lot ? `Add lines to dye lot ${lot.dyeLotNo}` : "New dye lot"}
      subtitle={takes[0] ? `${takes[0].line.partyName}${takes.find(t => t.line.shade)?.line.shade ? ` · ${takes.find(t => t.line.shade)!.line.shade}` : ""}` : undefined}
      onClose={onClose}
      footer={<DrawerFooter saving={saving} onClose={onClose} onSave={save} saveLabel={lot ? "Add lines" : "Create dye lot"} err={err} />}>
      <div className="space-y-4">
        {!lot && (
          <div className="grid grid-cols-2 gap-4">
            <Field label="Dye lot number" required hint="Suggested from the last one. It can change until dyeing starts.">
              <input className={controlInset} value={no} onChange={e => { typed.current = true; setNo(e.target.value); }} />
            </Field>
            <div className="col-span-2">
              <p className="text-[12px] text-stone-400 mb-1">Process (more than one for a blend; can be set later)</p>
              <ProcessPicker value={processes} onChange={setProcesses} />
            </div>
            <Field label="Expected Completion Date"><input type="date" className={controlInset} value={expected} onChange={e => setExpected(e.target.value)} /></Field>
            <Field label="Lab dip">
              <SelectField inset value={labDip} onChange={e => setLabDip(e.target.value)}>
                <option value="">Not stated</option>
                {LAB_DIPS.map(d => <option key={d} value={d}>{LAB_DIP_LABELS[d]}</option>)}
              </SelectField>
            </Field>
            <label className="flex items-center gap-2 text-[13px] text-stone-300 self-end pb-2"><input type="checkbox" checked={isSample} onChange={e => setIsSample(e.target.checked)} /> Sample run</label>
            {!lineShade && (
              <Field label="Colour" required hint="These lines were received without one.">
                <SelectField inset value={shadeId} onChange={e => setShadeId(e.target.value)}>
                  <option value="">Choose…</option>
                  {shades.filter(s => s.partyId === partyId).map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
                </SelectField>
              </Field>
            )}
          </div>
        )}

        {takes.map((t, i) => (
          <div key={t.line.lotId} className="rounded-lg border border-stone-800 p-3">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-[13px] text-stone-100">{t.line.itemName}</p>
                <p className="text-[12px] text-stone-500">
                  {t.line.order ? `Order ${t.line.order.customerRef ?? t.line.order.no} · ` : ""}Gate pass {t.line.gatePassNo ?? "—"} · lot {t.line.lotNo} · free {t.line.freeRolls != null ? `${t.line.freeRolls} rolls, ` : ""}{fmt.qty(t.line.freeKg)} kg
                </p>
                {t.line.labNeed ? <p className="text-[12px] text-amber-400">{LAB_NEED_TEXT[t.line.labNeed]}{t.line.fabricCheckNote ? ` "${t.line.fabricCheckNote}"` : ""}</p>
                  : t.line.approvalNo && <p className="text-[12px] text-stone-400">Colour approved, {t.line.approvalNo}{t.line.gate.fabricCheck ? "" : ". Fabric not checked at the gate"}</p>}
              </div>
              <button type="button" title="Leave this line out" aria-label="Leave this line out" onClick={() => setTakes(ts => ts.filter((_, k) => k !== i))}
                className="p-1.5 rounded-md text-stone-500 hover:text-rose-400 hover:bg-stone-800"><Trash2 size={14} /></button>
            </div>
            {t.line.rolls ? (
              <div className="mt-2">
                <div className="flex flex-wrap gap-1.5">
                  {t.line.rolls.map(r => (
                    <label key={r.id} className={`cursor-pointer rounded-md px-2 py-1 text-[12px] ring-1 ${t.rollIds.includes(r.id) ? "ring-stone-500 bg-stone-700 text-stone-100" : "ring-stone-800 text-stone-500"}`}>
                      <input type="checkbox" className="sr-only" checked={t.rollIds.includes(r.id)} onChange={() => tick(i, r.id)} />
                      {r.tag ?? r.rollNo}: {fmt.qty(r.weight)}
                    </label>
                  ))}
                </div>
                <p className="mt-2 text-[12px] text-stone-300">Taking {t.rolls} rolls, {fmt.qty(Number(t.kg))} kg</p>
              </div>
            ) : (
              <div className="mt-2 grid grid-cols-2 gap-3">
                {t.line.freeRolls != null && (
                  <Field label="Take rolls"><input inputMode="numeric" className={controlInset} value={t.rolls} onChange={e => set(i, { rolls: e.target.value })} /></Field>
                )}
                <Field label="Take kg"><CalcInput className={controlInset} value={t.kg} onChange={v => set(i, { kg: v })} /></Field>
              </div>
            )}
          </div>
        ))}

        {more.length > 0 && (
          <Field label="Add a line">
            <SelectField inset value="" onChange={e => { const l = more.find(x => x.lotId === e.target.value); if (l) setTakes(ts => [...ts, takeAll(l)]); }}>
              <option value="">Choose a received line…</option>
              {more.map(l => <option key={l.lotId} value={l.lotId}>{l.itemName} · gate pass {l.gatePassNo ?? "—"} · {fmt.qty(l.freeKg)} kg free</option>)}
            </SelectField>
          </Field>
        )}
        <p className="text-[13px] text-stone-200">Total: {totalRolls ? `${totalRolls} rolls, ` : ""}{fmt.qty(totalKg)} kg</p>
      </div>
    </Drawer>
  );
}
