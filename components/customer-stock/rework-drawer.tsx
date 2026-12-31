"use client";

/**
 * Record goods an exporter sent back. Each line is tied to the lot it left from (searched by lot number), or, for goods
 * delivered before the app, typed with its material and shade. Nothing here posts money.
 */

import { useEffect, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { Drawer, DrawerFooter, Field, SelectField, controlInset } from "@/components/form-kit";
import { uploadGatePassPhoto } from "@/components/customer-stock/gate-pass-photo";
import { fmt, formatDateShort, localToday } from "@/lib/format";
import { tell } from "@/lib/dialogs";
import { DIFF_REASONS, DEFAULT_WEIGHT_LIMIT_PCT, lineFigures, weightDifference } from "@/lib/dyeing/receiving";
import { REWORK_FAULTS, REWORK_WORK, overReturn, reworkError } from "@/lib/dyeing/rework";

type Named = { id: string; name: string };
type Found = {
  lotId: string; lotNo: string | null; sourceLotNo: string | null; dyeLot: string | null; itemName: string; shade: string | null;
  delivered: number; returned: number; deliveryLines: { id: string; deliveryNo: string | null; date: string; batchNo: string | null; qty: number }[];
};
type Line = {
  noOriginal: boolean; query: string; found: Found[] | null; lot: Found | null; deliveryLineId: string;
  typedLotNo: string; itemId: string; shadeId: string;
  rollsGate: string; weightGate: string; method: "total" | "rolls"; rollsReceived: string; weightReceived: string; rolls: string;
  diffReason: string; diffNote: string; reason: string; fault: string; work: string; overReason: string;
};
const blank: Line = {
  noOriginal: false, query: "", found: null, lot: null, deliveryLineId: "", typedLotNo: "", itemId: "", shadeId: "",
  rollsGate: "", weightGate: "", method: "total", rollsReceived: "", weightReceived: "", rolls: "",
  diffReason: "", diffNote: "", reason: "", fault: "review", work: "", overReason: "",
};
const num = (v: string) => (v.trim() === "" ? null : Number(v));
const link = "text-[12px] text-sky-400 hover:underline";

export function ReworkDrawer({ onClose, onDone }: { onClose: () => void; onDone: (summary: string) => void }) {
  const [parties, setParties] = useState<Named[]>([]);
  const [items, setItems] = useState<Named[]>([]);
  const [shades, setShades] = useState<Named[]>([]);
  const [reasons, setReasons] = useState<string[]>([]);
  const [limit, setLimit] = useState(DEFAULT_WEIGHT_LIMIT_PCT);
  const [head, setHead] = useState({ partyId: "", gatePassNo: "", gatePassDate: localToday(), receivedDate: localToday(), expectedDate: "", note: "" });
  const [photo, setPhoto] = useState<File | null>(null);
  const [lines, setLines] = useState<Line[]>([blank]);
  const [newReason, setNewReason] = useState("");
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    const list = (d: unknown) => (Array.isArray(d) ? d.map((p: any) => ({ id: p.id, name: p.name })).sort((a, b) => a.name.localeCompare(b.name)) : []);
    fetch("/api/customers").then(r => r.json()).then(d => setParties(list(d))).catch(() => setErr("Could not load customers."));
    fetch("/api/inventory/items?customerMaterial=only").then(r => r.json()).then(d => setItems(list(d))).catch(() => setErr("Could not load materials."));
    fetch("/api/customer-stock/rework/reasons").then(r => r.json()).then(d => setReasons(d?.reasons ?? [])).catch(() => setErr("Could not load reasons."));
  }, []);
  useEffect(() => {
    if (!head.partyId) return setShades([]);
    fetch(`/api/customer-stock/receiving-options?partyId=${head.partyId}`).then(r => r.json())
      .then(d => { setShades(d?.shades ?? []); if (d?.weightLimitPct != null) setLimit(d.weightLimitPct); }).catch(() => setErr("Could not load colours."));
  }, [head.partyId]);

  const set = (i: number, patch: Partial<Line>) => setLines(ls => ls.map((l, k) => (k === i ? { ...l, ...patch } : l)));
  const setH = (patch: Partial<typeof head>) => setHead(h => ({ ...h, ...patch }));

  async function search(i: number) {
    if (!head.partyId) return setErr("Choose the customer first.");
    const res = await fetch(`/api/customer-stock/rework/search?partyId=${head.partyId}&q=${encodeURIComponent(lines[i].query)}`);
    const d = await res.json().catch(() => null);
    if (Array.isArray(d)) set(i, { found: d, lot: null, deliveryLineId: "" }); else setErr(d?.error || "Could not search.");
  }

  async function addReason() {
    const res = await fetch("/api/customer-stock/rework/reasons", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: newReason }) });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) return setErr(d?.error || "Could not add the reason");
    setReasons(d.reasons); setNewReason(""); setErr(null);
  }

  async function save() {
    const payload = {
      ...head,
      lines: lines.map(l => ({
        lotId: l.noOriginal ? null : l.lot?.lotId ?? null, deliveryLineId: l.noOriginal ? null : l.deliveryLineId || null,
        typedLotNo: l.noOriginal ? l.typedLotNo : null, itemId: l.noOriginal ? l.itemId : null, shadeId: l.noOriginal || !l.lot?.shade ? l.shadeId || null : null,
        rollsGate: num(l.rollsGate), weightGate: num(l.weightGate), method: l.method, rollsReceived: num(l.rollsReceived), weightReceived: num(l.weightReceived),
        rolls: l.rolls, diffReason: l.diffReason, diffNote: l.diffNote, reason: l.reason, fault: l.fault, work: l.work, overReason: l.overReason,
      })),
    };
    const unchosen = lines.findIndex(l => !l.noOriginal && !l.lot);
    if (unchosen >= 0) return setErr(`Line ${unchosen + 1}: search and choose the original lot, or mark it as delivered before the app.`);
    const why = reworkError(payload, limit);
    if (why) return setErr(why);
    setSaving(true); setErr(null);
    try {
      const res = await fetch("/api/customer-stock/rework", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "Could not record the return");
      if (photo) await uploadGatePassPhoto(data.id, photo).catch(e => tell(`${data.receiptNo} was recorded, but the photo was not saved: ${e.message}. Add it from the list.`));
      onDone(`${data.receiptNo} recorded. Lot${data.lotNos.length === 1 ? "" : "s"}: ${data.lotNos.join(", ")}.`);
    } catch (e: any) { setErr(e.message); } finally { setSaving(false); }
  }

  return (
    <Drawer title="Goods returned for rework" size="2xl" subtitle="Goes back on the lot it left from. No cost, nothing on your books." onClose={onClose}
      footer={<DrawerFooter saving={saving} onClose={onClose} onSave={save} saveLabel="Record return" err={err} />}>
      <div className="space-y-5">
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
          <Field label="Customer" required>
            <SelectField inset value={head.partyId} onChange={e => { setH({ partyId: e.target.value }); setLines(ls => ls.map(l => ({ ...l, found: null, lot: null, deliveryLineId: "", shadeId: "" }))); }}>
              <option value="">Choose…</option>{parties.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
            </SelectField>
          </Field>
          <Field label="Customer's gate pass no." required><input className={controlInset} value={head.gatePassNo} onChange={e => setH({ gatePassNo: e.target.value })} /></Field>
          <Field label="Gate pass date" required><input type="date" className={controlInset} value={head.gatePassDate} onChange={e => setH({ gatePassDate: e.target.value })} /></Field>
          <Field label="Received on" required><input type="date" className={controlInset} value={head.receivedDate} onChange={e => setH({ receivedDate: e.target.value })} /></Field>
          <Field label="Expected Completion Date"><input type="date" className={controlInset} value={head.expectedDate} onChange={e => setH({ expectedDate: e.target.value })} /></Field>
          <Field label="Gate pass photo"><input type="file" accept="image/*,application/pdf" className="text-[12px] text-stone-400" onChange={e => setPhoto(e.target.files?.[0] ?? null)} /></Field>
          <Field label="Remarks" className="col-span-2 sm:col-span-3"><input className={controlInset} value={head.note} onChange={e => setH({ note: e.target.value })} /></Field>
        </div>

        {lines.map((l, i) => {
          const f = lineFigures(l);
          const diff = weightDifference(l, limit);
          const over = !l.noOriginal && l.lot && f.weightReceived > 0 ? overReturn(f.weightReceived, l.lot.delivered, l.lot.returned) : 0;
          return (
            <div key={i} className="rounded-lg border border-stone-800 p-3 space-y-3">
              <div className="flex items-center gap-4 text-[12px] text-stone-300">
                <span className="font-semibold">Line {i + 1}</span>
                <label className="flex items-center gap-1.5">
                  <input type="checkbox" checked={l.noOriginal} onChange={e => set(i, { noOriginal: e.target.checked, lot: null, found: null, deliveryLineId: "" })} />
                  Delivered before the app (no original)
                </label>
              </div>
              {l.noOriginal ? (
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                  <Field label="Lot number" required><input className={controlInset} value={l.typedLotNo} onChange={e => set(i, { typedLotNo: e.target.value })} /></Field>
                  <Field label="Fabric or trim" required>
                    <SelectField inset value={l.itemId} onChange={e => set(i, { itemId: e.target.value })}>
                      <option value="">Choose…</option>{items.map(x => <option key={x.id} value={x.id}>{x.name}</option>)}
                    </SelectField>
                  </Field>
                  <Field label="Colour" required>
                    <SelectField inset value={l.shadeId} onChange={e => set(i, { shadeId: e.target.value })}>
                      <option value="">Choose…</option>{shades.map(x => <option key={x.id} value={x.id}>{x.name}</option>)}
                    </SelectField>
                  </Field>
                </div>
              ) : (
                <>
                  <Field label="Original lot" required hint="Our lot number, the customer's, or the dye lot">
                    <div className="flex gap-2">
                      <input className={controlInset} value={l.query} onChange={e => set(i, { query: e.target.value })} onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); search(i); } }} />
                      <button type="button" className="h-8 px-3 rounded-md text-[12px] ring-1 ring-stone-700 bg-stone-800 text-stone-300" onClick={() => search(i)}>Search</button>
                    </div>
                  </Field>
                  {l.found && !l.lot && (l.found.length === 0 ? <p className="text-[12px] text-stone-500">No lot of this customer matches.</p> : (
                    <ul className="divide-y divide-stone-800 text-[12px]">
                      {l.found.map(x => (
                        <li key={x.lotId}>
                          <button type="button" className="w-full text-left py-1.5 text-stone-300 hover:text-white" onClick={() => set(i, { lot: x })}>
                            <span className="font-mono">{x.lotNo}</span>{x.sourceLotNo ? ` (${x.sourceLotNo})` : ""}{x.dyeLot ? ` · dye lot ${x.dyeLot}` : ""} · {x.itemName}{x.shade ? ` · ${x.shade}` : ""} · delivered {fmt.qty(x.delivered)} kg
                          </button>
                        </li>
                      ))}
                    </ul>
                  ))}
                  {l.lot && (
                    <div className="grid grid-cols-2 gap-3">
                      <div className="text-[13px] text-stone-200">
                        <span className="font-mono">{l.lot.lotNo}</span> · {l.lot.itemName} · {l.lot.shade ?? "no colour recorded"}
                        <div className="text-[12px] text-stone-500">Delivered {fmt.qty(l.lot.delivered)} kg, returned earlier {fmt.qty(l.lot.returned)} kg. <button type="button" className={link} onClick={() => set(i, { lot: null, deliveryLineId: "" })}>Change</button></div>
                      </div>
                      <Field label="Delivery it came back from">
                        <SelectField inset value={l.deliveryLineId} onChange={e => set(i, { deliveryLineId: e.target.value })}>
                          <option value="">Not sure</option>
                          {l.lot.deliveryLines.map(d => <option key={d.id} value={d.id}>{d.deliveryNo} · {formatDateShort(d.date)} · {d.batchNo} · {fmt.qty(d.qty)} kg</option>)}
                        </SelectField>
                      </Field>
                    </div>
                  )}
                </>
              )}
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                <Field label="Reason" required>
                  <SelectField inset value={l.reason} onChange={e => set(i, { reason: e.target.value })}>
                    <option value="">Choose…</option>{reasons.map(r => <option key={r} value={r}>{r}</option>)}
                  </SelectField>
                </Field>
                <Field label="Who caused it">
                  <SelectField inset value={l.fault} onChange={e => set(i, { fault: e.target.value })}>
                    {REWORK_FAULTS.map(x => <option key={x.value} value={x.value}>{x.label}</option>)}
                  </SelectField>
                </Field>
                <Field label="Work needed" required>
                  <SelectField inset value={l.work} onChange={e => set(i, { work: e.target.value })}>
                    <option value="">Choose…</option>{REWORK_WORK.map(x => <option key={x.value} value={x.value}>{x.label}</option>)}
                  </SelectField>
                </Field>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
                <Field label="Rolls on gate pass" required><input inputMode="numeric" className={controlInset} value={l.rollsGate} onChange={e => set(i, { rollsGate: e.target.value })} /></Field>
                <Field label="Weight on gate pass (kg)" required><input inputMode="decimal" className={controlInset} value={l.weightGate} onChange={e => set(i, { weightGate: e.target.value })} /></Field>
                <Field label="How it was weighed">
                  <SelectField inset value={l.method} onChange={e => set(i, { method: e.target.value as Line["method"] })}>
                    <option value="total">All together</option><option value="rolls">Roll by roll</option>
                  </SelectField>
                </Field>
                <Field label="Rolls received" required><input inputMode="numeric" className={controlInset} readOnly={l.method === "rolls"} value={l.method === "rolls" ? String(f.rollsReceived) : l.rollsReceived} onChange={e => set(i, { rollsReceived: e.target.value })} /></Field>
                <Field label="Weight received (kg)" required><input inputMode="decimal" className={controlInset} readOnly={l.method === "rolls"} value={l.method === "rolls" ? String(f.weightReceived) : l.weightReceived} onChange={e => set(i, { weightReceived: e.target.value })} /></Field>
              </div>
              {l.method === "rolls" && (
                <Field label="Roll weights (kg)" error={f.rollError ?? undefined} hint="Type a weight, press Enter, type the next roll.">
                  <textarea className={`${controlInset} h-24 font-mono`} value={l.rolls} onChange={e => set(i, { rolls: e.target.value })} />
                </Field>
              )}
              {diff?.flagged && (
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  <Field label={`Difference ${fmt.qty(diff.kg)} kg: reason`} required>
                    <SelectField inset value={l.diffReason} onChange={e => set(i, { diffReason: e.target.value })}>
                      <option value="">Choose…</option>{DIFF_REASONS.map(r => <option key={r.value} value={r.value}>{r.label}</option>)}
                    </SelectField>
                  </Field>
                  <Field label="Note" required={l.diffReason === "other"} className="col-span-2 sm:col-span-3"><input className={controlInset} value={l.diffNote} onChange={e => set(i, { diffNote: e.target.value })} /></Field>
                </div>
              )}
              {over > 0 && (
                <Field label="More than was delivered: reason" required hint={`${fmt.qty(over)} kg more than delivered less earlier returns. It can still be recorded.`}>
                  <input className={controlInset} value={l.overReason} onChange={e => set(i, { overReason: e.target.value })} />
                </Field>
              )}
              {lines.length > 1 && (
                <button type="button" onClick={() => setLines(ls => ls.filter((_, k) => k !== i))} className="flex items-center gap-1 text-[12px] text-stone-500 hover:text-rose-400"><Trash2 size={13} /> Remove this line</button>
              )}
            </div>
          );
        })}
        <div className="flex flex-wrap items-center gap-4">
          <button type="button" onClick={() => setLines(ls => [...ls, { ...blank }])} className="flex items-center gap-1.5 text-[13px] text-stone-300 hover:text-white"><Plus size={14} /> Add another line</button>
          <div className="ml-auto flex items-center gap-2">
            <input aria-label="New reason" placeholder="New reason (admin)" className={`${controlInset} w-48`} value={newReason} onChange={e => setNewReason(e.target.value)} />
            <button type="button" className={link} onClick={addReason}>Add reason</button>
          </div>
        </div>
      </div>
    </Drawer>
  );
}
