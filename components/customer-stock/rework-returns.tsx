"use client";

/** Goods sent back to be worked again: what came back, whose fault, what is still waiting for a batch. One row per returned line. */

import { useEffect, useMemo, useState } from "react";
import { ExternalLink, Image as ImageIcon, Layers, Loader2, Undo2 } from "lucide-react";
import { Drawer, DrawerFooter, Field, SelectField, controlInset } from "@/components/form-kit";
import {
  useListView, ListPage, ListPageHeader, ListToolbar, ListChips, ListScroll, ListHead, ListFoot,
  listTable, listRow, listNumCell, type ListColumn,
} from "@/components/list-view";
import { ListFilterBar, RowMenu, RowOpen, openRow } from "@/components/row-actions";
import { ReworkDrawer } from "@/components/customer-stock/rework-drawer";
import { ReworkReturnDrawer, faultLabel, workLabel, type ReworkLine, type ReworkReturn } from "@/components/customer-stock/rework-return-drawer";
import { uploadGatePassPhoto } from "@/components/customer-stock/gate-pass-photo";
import { useJob } from "@/components/use-job";
import { Button, EmptyState, Toast } from "@/components/ui";
import { askConfirm } from "@/lib/dialogs";
import { fmt, formatDateShort, localToday } from "@/lib/format";
import { matches } from "@/lib/dyeing/batch-list";
import { reworkTab, type ReworkTab } from "@/lib/dyeing/list-steps";

type Row = ReworkLine & { ret: ReworkReturn; at: Exclude<ReworkTab, "all"> };
const STATE: Record<Row["at"], { label: string; tone: string }> = {
  plan: { label: "To plan", tone: "text-amber-400" }, work: { label: "Being reworked", tone: "text-sky-400" },
  done: { label: "Reworked", tone: "text-emerald-400" }, void: { label: "Void", tone: "text-stone-500 line-through" },
};

const send = async (url: string, method: string, body?: unknown) => {
  const res = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const d = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(d?.error || "Could not save");
  return d;
};

export function ReworkReturnsPage() {
  const { may } = useJob();
  const [returns, setReturns] = useState<ReworkReturn[] | null>(null);
  const [adding, setAdding] = useState(false);
  const [opened, setOpened] = useState<string | null>(null);   // return shown in full
  const [planning, setPlanning] = useState<ReworkLine | null>(null);
  const [tab, setTab] = useState<ReworkTab>("all");
  const [q, setQ] = useState("");
  const [toast, setToast] = useState<{ message: string; type: string } | null>(null);
  const say = (message: string, type = "success") => setToast({ message, type });

  async function load() {
    try { setReturns((await send("/api/customer-stock/rework", "GET")).returns); }
    catch (e: any) { setReturns(r => r ?? []); say(e.message, "error"); }
  }
  useEffect(() => { load(); }, []);

  async function act(fn: () => Promise<unknown>, done: string) {
    try { await fn(); say(done); await load(); } catch (e: any) { say(e.message, "error"); }
  }
  async function voidIt(r: ReworkReturn) {
    if (!await askConfirm(`Void return ${r.receiptNo ?? ""} from ${r.partyName}? This only works while the goods are untouched.`)) return;
    act(() => send(`/api/customer-stock/rework/${r.id}`, "DELETE"), "Return voided");
  }
  const plan = (l: ReworkLine) => { setOpened(null); setPlanning(l); };

  const rows = useMemo<Row[]>(() => (returns ?? []).flatMap(ret => ret.lines.map(l => ({ ...l, ret, at: reworkTab({ returnStatus: ret.status, pending: l.pending, batches: l.batches }) }))), [returns]);
  const found = useMemo(() => rows.filter(r => matches(q, [r.ret.receiptNo, r.ret.partyName, r.ret.gatePassNo, r.lotNo, r.sourceLotNo, r.itemName, r.shade, r.reason, ...r.batches.map(b => b.no)])), [rows, q]);
  const shown = useMemo(() => found.filter(r => tab === "all" || r.at === tab), [found, tab]);
  const tabs = ([["all", "All"], ["plan", "To plan"], ["work", "Being reworked"], ["done", "Reworked"], ["void", "Void"]] as [ReworkTab, string][])
    .map(([key, label]): { key: ReworkTab; label: string; count: number } => ({ key, label, count: found.filter(r => key === "all" || r.at === key).length }));
  const COLS = useMemo<ListColumn<Row>[]>(() => [
    { key: "no", label: "Return", sort: r => r.ret.receiptNo, filter: { kind: "text", value: r => `${r.ret.receiptNo ?? ""} ${r.ret.gatePassNo ?? ""}` } },
    { key: "customer", label: "Customer", sort: r => r.ret.partyName, filter: { kind: "multi", value: r => r.ret.partyName } },
    { key: "received", label: "Received", sort: r => r.ret.receivedDate, descFirst: true },
    { key: "lot", label: "Lot", sort: r => r.lotNo, filter: { kind: "text", value: r => `${r.lotNo ?? ""} ${r.sourceLotNo ?? ""}` } },
    { key: "item", label: "Material and colour", sort: r => r.itemName, filter: { kind: "text", value: r => `${r.itemName} ${r.shade ?? ""}` } },
    { key: "kg", label: "Returned kg", align: "right", sort: r => r.weight, descFirst: true, sum: r => (r.at === "void" ? 0 : r.weight), sumFormat: n => fmt.weight(n) },
    { key: "reason", label: "Reason", sort: r => r.reason, filter: { kind: "multi", value: r => r.reason } },
    { key: "fault", label: "Fault", sort: r => faultLabel(r.fault), filter: { kind: "multi", value: r => faultLabel(r.fault) } },
    { key: "state", label: "Status", sort: r => STATE[r.at].label },
  ], []);
  const lv = useListView(shown, COLS, { storageKey: "rework-returns", defaultSort: "received", defaultDir: "desc" });
  const current = returns?.find(r => r.id === opened);

  return (
    <ListPage>
      <ListPageHeader title="Rework returns" subtitle="Goods customers sent back after delivery. They go back on their original lot and are reworked in their own batches.">
        {may("receive") && <Button icon={Undo2} onClick={() => setAdding(true)}>Record return</Button>}
      </ListPageHeader>
      {!returns ? <div className="flex items-center gap-2 text-[13px] text-stone-500 py-10 justify-center"><Loader2 size={15} className="animate-spin" /> Loading…</div>
        : rows.length === 0 ? <div className="p-6"><EmptyState icon={Undo2} title="Nothing has come back" description="When a customer sends finished goods back, record them here. They keep their original lot, and you plan a rework batch for them." action={may("receive") ? <Button icon={Undo2} onClick={() => setAdding(true)}>Record return</Button> : undefined} /></div>
        : (
          <>
            <ListFilterBar label="Returns to show" tabs={tabs} value={tab} onChange={setTab} q={q} onSearch={setQ} placeholder="Search return, customer, lot…" />
            <ListToolbar lv={lv} noun="returned line" filtered={!!q.trim()} />
            <ListChips lv={lv} />
            <ListScroll lv={lv} empty="No returns here. Try another tab, or clear the search and filters.">
              <table className={listTable}>
                <ListHead lv={lv} trailing={1} />
                <tbody>
                  {lv.rows.map(r => (
                    <tr key={r.id} className={`${listRow()} cursor-pointer`} onClick={e => openRow(e, () => setOpened(r.ret.id))}>
                      <td className="px-2 py-2"><RowOpen onOpen={() => setOpened(r.ret.id)}>{r.ret.receiptNo ?? "Return"}</RowOpen>{r.ret.gatePassNo ? <div className="text-[11px] text-stone-500">Gate pass {r.ret.gatePassNo}</div> : null}</td>
                      <td className="px-2 py-2 text-stone-200">{r.ret.partyName}</td>
                      <td className="px-2 py-2 text-stone-400 whitespace-nowrap">{formatDateShort(r.ret.receivedDate)}</td>
                      <td className="px-2 py-2 font-mono text-[12px] text-stone-300">{r.lotNo ?? "—"}{r.sourceLotNo ? <div className="font-sans text-[11px] text-stone-500">{r.sourceLotNo}</div> : null}</td>
                      <td className="px-2 py-2 text-stone-300">{r.itemName}{r.shade ? <div className="text-[11px] text-stone-500">{r.shade}</div> : null}</td>
                      <td className={`${listNumCell} text-stone-200`}>{fmt.weight(r.weight)}{r.over > 0 ? <div className="text-[11px] text-amber-400">{fmt.weight(r.over)} over delivered</div> : null}</td>
                      <td className="px-2 py-2 text-stone-300">{r.reason}<div className="text-[11px] text-stone-500">{workLabel(r.work)}</div></td>
                      <td className="px-2 py-2 text-stone-300">{faultLabel(r.fault)}{r.fault === "exporter" && r.charge ? <div className="text-[11px] text-stone-500">To be charged</div> : null}</td>
                      <td className="px-2 py-2"><span className={STATE[r.at].tone}>{STATE[r.at].label}</span>{r.batches.map((b, i) => <div key={b.no ?? i} className="text-[11px] text-stone-500">{b.no} {b.status.toLowerCase()}</div>)}</td>
                      <td className="px-2 py-2">
                        <div className="flex justify-end items-center gap-1.5 whitespace-nowrap">
                          {r.at === "plan" && may("plan") && <Button size="sm" variant="secondary" onClick={() => plan(r)}>Plan batch</Button>}
                          <RowMenu label={r.ret.receiptNo ?? "this return"} items={[
                            { label: "Open return", icon: ExternalLink, onClick: () => setOpened(r.ret.id) },
                            r.batches.length > 0 && { label: "Open Machine Batches", icon: Layers, href: "/supply-chain/loads" },
                            !!r.ret.photoName && { label: "View gate pass photo", icon: ImageIcon, onClick: () => { window.open(`/api/customer-stock/${r.ret.id}/photo`, "_blank", "noopener"); } },
                            r.at !== "void" && may("receive") && { label: "Void the whole return", icon: Undo2, danger: true, onClick: () => voidIt(r.ret) },
                          ]} />
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
                {lv.rows.length > 0 && <ListFoot lv={lv} noun="returned line" trailing={1} />}
              </table>
            </ListScroll>
          </>
        )}
      {current && <ReworkReturnDrawer ret={current} onClose={() => setOpened(null)} onPlan={plan} onVoid={() => voidIt(current)}
        onPhoto={f => act(() => uploadGatePassPhoto(current.id, f), "Photo saved")}
        onFault={(l, fault, charge) => act(() => send(`/api/customer-stock/rework/lines/${l.id}`, "PATCH", { fault, charge }), "Saved")} />}
      {adding && <ReworkDrawer onClose={() => setAdding(false)} onDone={m => { setAdding(false); say(m); load(); }} />}
      {planning && <PlanDrawer line={planning} onClose={() => setPlanning(null)} onDone={m => { setPlanning(null); say(m); load(); }} />}
      <Toast toast={toast} onClose={() => setToast(null)} />
    </ListPage>
  );
}

function PlanDrawer({ line, onClose, onDone }: { line: ReworkLine; onClose: () => void; onDone: (m: string) => void }) {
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
