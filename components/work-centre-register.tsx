"use client";

/**
 * Work Centres — where production work is done, and what an hour of it costs.
 * A BOM's operations say how many hours a batch takes at a centre; an MO
 * copies those hours and these rates when it is planned, and each completion
 * charges hours × rate into the output's cost (Labour / Overhead absorbed).
 */

import { MACHINE_TYPES } from "@/lib/dyeing/setup";
import { useEffect, useMemo, useState } from "react";
import { Factory, PencilLine, Plus, Power, RefreshCw } from "lucide-react";
import {
  useListView, ListPage, ListPageHeader, ListToolbar, ListChips, ListScroll, ListHead, ListFoot,
  listTable, listRow, listNumCell, type ListColumn,
} from "@/components/list-view";
import { ListFilterBar, RowMenu, openRow } from "@/components/row-actions";
import { useIsAdmin } from "@/components/use-is-admin";
import { matches } from "@/lib/dyeing/batch-list";
import { Button, Toast } from "@/components/ui";
import { Drawer, DrawerFooter, Field, SelectField, controlInset, t } from "@/components/form-kit";
import { DEPTHS } from "@/lib/dyeing/shades";
import { STEPS, STEP_LABELS } from "@/lib/dyeing/routes";
import { fmt } from "@/lib/format";
import { useData } from "@/components/data-provider";
import { useWorkspaces } from "@/components/use-workspaces";
import { askConfirm } from "@/lib/dialogs";

type WC = {
  id: string; code: string | null; name: string; labourRate: number; overheadRate: number; status: string;
  kind: string | null; maxLoad: number | null; minLoad: number | null; loadUom: string | null; cycleHours: number | null; parallelUnits: number; hoursPerDay: number | null; liquorRatio: number | null; steps: string[] | null; fabricForm: string | null; changeoverMinutes: number | null; shadeDepths: string[] | null;
};

export function WorkCentreRegister() {
  const { orgSettings } = useData() as any;
  const ccy = orgSettings?.currency ?? "EUR";
  // The Dyeing menu names this screen differently. False until the organisation has loaded, so the server and first
  // client render agree.
  const { department } = useWorkspaces();
  const inCoManufacturer = !!orgSettings?.enabledModules && department === "processing";
  const [rows, setRows] = useState<WC[] | null>(null);
  const [edit, setEdit] = useState<WC | "new" | null>(null);
  const [toast, setToast] = useState<any>(null);
  async function load() {
    const r = await fetch("/api/production/work-centres");
    const d = await r.json().catch(() => []);
    setRows(Array.isArray(d) ? d : []);
  }
  useEffect(() => { load(); }, []);

  const isAdmin = useIsAdmin();
  const [tab, setTab] = useState<"Active" | "Inactive" | "all">("all");
  const [q, setQ] = useState("");
  const noun = inCoManufacturer ? "machine" : "work centre";
  async function setStatus(r: WC, status: string) {
    if (status === "Inactive" && !await askConfirm(`Make ${r.name} inactive? New work cannot be planned on it. You can make it active again at any time.`)) return;
    const res = await fetch(`/api/production/work-centres/${r.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ status }) });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) { setToast({ message: d?.error || "Could not change it.", type: "error" }); return; }
    setToast({ message: `${r.name} is ${status.toLowerCase()}`, type: "success" }); load();
  }
  const listRows = rows ?? [];
  const found = useMemo(() => (rows ?? []).filter(r => matches(q, [r.name, r.code, r.kind, ...(r.steps ?? []).map(s => (STEP_LABELS as Record<string, string>)[s])])), [rows, q]);
  const shown = useMemo(() => found.filter(r => tab === "all" || r.status === tab), [found, tab]);
  const tabs = (["all", "Active", "Inactive"] as const).map(key => ({ key, label: key === "all" ? "All" : key, count: found.filter(r => key === "all" || r.status === key).length }));
  const WC_COLS = useMemo<ListColumn<WC>[]>(() => [
    { key: "name", label: inCoManufacturer ? "Machine" : "Work centre", sort: r => r.name, filter: { kind: "text", value: r => r.name } },
    { key: "code", label: "Code", sort: r => r.code, filter: { kind: "text", value: r => r.code } },
    { key: "capacity", label: "Batch capacity", align: "right", sort: r => r.maxLoad ?? 0 },
    { key: "labourRate", label: "Labour / hour", align: "right", sort: r => r.labourRate },
    { key: "overheadRate", label: "Overhead / hour", align: "right", sort: r => r.overheadRate },
    { key: "totalRate", label: "Total / hour", align: "right", sort: r => r.labourRate + r.overheadRate, descFirst: true },
    { key: "status", label: "Status", sort: r => r.status, filter: { kind: "multi", value: r => r.status } },
  ], [inCoManufacturer]);
  const lv = useListView(shown, WC_COLS, { storageKey: "work-centres", defaultSort: "name" });

  return (
    <ListPage>
      <ListPageHeader title={inCoManufacturer ? "Machines" : "Work Centres"} subtitle="Where production work is done and what an hour of it costs. BOM operations charge these rates into the output's cost.">
        <button onClick={load} className="p-2 rounded-lg hover:bg-stone-800 text-stone-500" title="Refresh"><RefreshCw size={15} className={rows === null ? "animate-spin" : ""} /></button>
        <Button icon={Plus} onClick={() => setEdit("new")}>{inCoManufacturer ? "New machine" : "New work centre"}</Button>
      </ListPageHeader>

      {rows === null ? (
        <p className="px-4 py-8 text-center text-[13px] text-stone-500">Loading…</p>
      ) : (
        <>
          <ListFilterBar label="Which to show" tabs={tabs} value={tab} onChange={setTab} q={q} onSearch={setQ} placeholder={`Search ${noun}, step…`} />
          <ListToolbar lv={lv} noun={noun} filtered={!!q.trim()} />
          <ListChips lv={lv} />
          <ListScroll lv={lv} empty={listRows.length === 0
            ? "No work centres yet. Add one — a sewing line, a cutting table, a dye house — with its hourly rates."
            : "Nothing here. Try another tab, or clear the search and filters."}>
            <table className={listTable}>
              <ListHead lv={lv} trailing={1} />
              <tbody>
                {lv.rows.map(r => (
                  <tr key={r.id} onClick={e => openRow(e, () => setEdit(r))} className={`${listRow()} cursor-pointer`}>
                    <td className="px-2 py-2"><button type="button" onClick={() => setEdit(r)} className="text-stone-100 font-medium text-left hover:text-sky-400 hover:underline">{r.name}</button></td>
                    <td className="px-2 py-2 font-mono text-[12px] text-stone-400">{r.code || "—"}</td>
                    <td className={`${listNumCell} text-stone-300`}>
                      {r.maxLoad ? <>{fmt.qty(r.maxLoad)} {r.loadUom ?? ""}{r.parallelUnits > 1 ? <span className="text-stone-500"> × {r.parallelUnits}</span> : null}</> : <span className="text-stone-600">no limit</span>}
                    </td>
                    <td className={`${listNumCell} text-stone-300`}>{fmt.money(r.labourRate, ccy)}</td>
                    <td className={`${listNumCell} text-stone-300`}>{fmt.money(r.overheadRate, ccy)}</td>
                    <td className={`${listNumCell} text-stone-100`}>{fmt.money(r.labourRate + r.overheadRate, ccy)}</td>
                    <td className="px-2 py-2 text-stone-400">{r.status}</td>
                    <td className="px-2 py-2 text-right">
                      <RowMenu label={r.name} items={[
                        { label: isAdmin ? "Edit" : "Open", icon: PencilLine, onClick: () => setEdit(r) },
                        isAdmin && (r.status === "Inactive" ? { label: "Make active", icon: Power, onClick: () => setStatus(r, "Active") } : { label: "Make inactive", icon: Power, danger: true, onClick: () => setStatus(r, "Inactive") }),
                      ]} />
                    </td>
                  </tr>
                ))}
              </tbody>
              {lv.rows.length > 0 && <ListFoot lv={lv} noun={noun} trailing={1} />}
            </table>
          </ListScroll>
        </>
      )}

      {edit && <WorkCentreDrawer machine={inCoManufacturer} wc={edit === "new" ? null : edit} onClose={() => setEdit(null)}
        onSaved={msg => { setEdit(null); load(); setToast({ message: msg, type: "success" }); }} />}
      <Toast toast={toast} onClose={() => setToast(null)} />
    </ListPage>
  );
}

function WorkCentreDrawer({ wc, machine, onClose, onSaved }: { wc: WC | null; machine: boolean; onClose: () => void; onSaved: (msg: string) => void }) {
  const [steps, setSteps] = useState<string[]>(wc?.steps ?? []);
  const [depths, setDepths] = useState<string[]>(wc?.shadeDepths ?? []);
  const [f, setF] = useState({
    name: wc?.name ?? "", code: wc?.code ?? "", labourRate: String(wc?.labourRate ?? ""), overheadRate: String(wc?.overheadRate ?? ""), status: wc?.status ?? "Active",
    kind: wc?.kind ?? "", maxLoad: wc?.maxLoad != null ? String(wc.maxLoad) : "", minLoad: wc?.minLoad != null ? String(wc.minLoad) : "",
    loadUom: wc?.loadUom ?? (machine && !wc ? "kg" : ""), cycleHours: wc?.cycleHours != null ? String(wc.cycleHours) : "", parallelUnits: String(wc?.parallelUnits ?? 1), hoursPerDay: wc?.hoursPerDay != null ? String(wc.hoursPerDay) : "", liquorRatio: wc?.liquorRatio != null ? String(wc.liquorRatio) : "", fabricForm: wc?.fabricForm ?? "", changeoverMinutes: wc?.changeoverMinutes != null ? String(wc.changeoverMinutes) : "",
  });
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const set = (k: keyof typeof f, v: string) => setF(p => ({ ...p, [k]: v }));
  async function save() {
    setSaving(true); setErr(null);
    const r = await fetch(wc ? `/api/production/work-centres/${wc.id}` : "/api/production/work-centres", {
      method: wc ? "PATCH" : "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...f, steps, shadeDepths: depths, labourRate: f.labourRate || 0, overheadRate: f.overheadRate || 0 }),
    });
    const d = await r.json().catch(() => ({}));
    setSaving(false);
    if (!r.ok) { setErr(d?.error || "Could not save."); return; }
    onSaved(`${machine ? "Machine" : "Work centre"} ${wc ? "updated" : "created"}`);
  }
  async function remove() {
    if (!wc || !await askConfirm(`Delete "${wc.name}"?`)) return;
    const r = await fetch(`/api/production/work-centres/${wc.id}`, { method: "DELETE" });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) { setErr(d?.error || "Could not delete."); return; }
    onSaved(`${machine ? "Machine" : "Work centre"} deleted`);
  }
  return (
    <Drawer title={wc ? `Edit ${wc.name}` : machine ? "New machine" : "New work centre"} onClose={onClose}
      footer={<DrawerFooter saving={saving} onClose={onClose} onSave={save} saveLabel={wc ? "Save" : "Create"} err={err} saveDisabled={!f.name.trim()}
        extra={wc ? <button onClick={remove} className="text-[12px] text-stone-500 hover:text-rose-400">Delete</button> : undefined} />}>
      <div className="space-y-4">
        <Field label="Name" required hint={machine ? "As people call it on the floor, e.g. Winch 2" : "e.g. Sewing line 1, Cutting table"}>
          <input className={controlInset} value={f.name} onChange={e => set("name", e.target.value)} autoFocus />
        </Field>
        <Field label={machine ? "Machine number" : "Code"} hint={machine ? "Optional. The number painted on it" : undefined}><input className={controlInset} value={f.code} onChange={e => set("code", e.target.value)} /></Field>
        <div className="grid grid-cols-2 gap-4">
          <Field label="Labour rate per hour" hint="Wages charged into production.">
            <input type="number" min="0" step="any" className={controlInset} value={f.labourRate} onChange={e => set("labourRate", e.target.value)} />
          </Field>
          <Field label="Overhead rate per hour" hint="Power, rent, depreciation of the line.">
            <input type="number" min="0" step="any" className={controlInset} value={f.overheadRate} onChange={e => set("overheadRate", e.target.value)} />
          </Field>
        </div>
        <div className="pt-1">
          <p className="text-[13px] font-medium text-stone-200">Batch capacity <span className="text-stone-500 font-normal">(optional)</span></p>
          <p className={`${t.hint} mb-3`}>For machines that run in batches. A lot bigger than the largest batch is split into several batches. Leave empty for no limit.</p>
          <div className="grid grid-cols-2 gap-4">
            <Field label="Largest batch" hint={`Most it takes at once${machine ? ", in kg" : ""}`}><input inputMode="decimal" className={controlInset} value={f.maxLoad} onChange={e => set("maxLoad", e.target.value)} /></Field>
            <Field label="Smallest batch" hint={`Smallest worth running${machine ? ", in kg" : ""}`}><input inputMode="decimal" className={controlInset} value={f.minLoad} onChange={e => set("minLoad", e.target.value)} /></Field>
            {(!machine || f.loadUom !== "kg") && <Field label="Unit of the batch" hint="kg, l, pcs…"><input className={controlInset} value={f.loadUom} onChange={e => set("loadUom", e.target.value)} /></Field>}
            <Field label="Machine type" hint={machine ? undefined : "e.g. press, mixer"}><input className={controlInset} list={machine ? "machine-types" : undefined} value={f.kind} onChange={e => set("kind", e.target.value)} />{machine && <datalist id="machine-types">{MACHINE_TYPES.map(m => <option key={m.type} value={m.type} />)}</datalist>}</Field>
            <Field label="Hours per batch" hint="From loading to unloading"><input inputMode="decimal" className={controlInset} value={f.cycleHours} onChange={e => set("cycleHours", e.target.value)} /></Field>
            <Field label="Hours it runs a day" hint="24 if day and night"><input inputMode="decimal" className={controlInset} value={f.hoursPerDay} onChange={e => set("hoursPerDay", e.target.value)} /></Field>
            <Field label="Liquor ratio, 1 to" hint="Litres of bath per kg: 8 for 1:8"><input inputMode="decimal" className={controlInset} value={f.liquorRatio} onChange={e => set("liquorRatio", e.target.value)} /></Field>
            <Field label="How many the same" hint="Machines sharing this line, each with its own batch"><input inputMode="numeric" className={controlInset} value={f.parallelUnits} onChange={e => set("parallelUnits", e.target.value)} /></Field>
            <Field label="Takes fabric as" hint="For finishing machines">
              <SelectField inset value={f.fabricForm} onChange={e => set("fabricForm", e.target.value)}>
                <option value="">Not set</option><option value="tube">Tube</option><option value="open">Open width</option><option value="both">Both</option>
              </SelectField>
            </Field>
            <Field label="Cleaning before a lighter colour (minutes)" hint="The boil-out"><input inputMode="numeric" className={controlInset} value={f.changeoverMinutes} onChange={e => set("changeoverMinutes", e.target.value)} /></Field>
            <Field label="Depths it may run" hint="None chosen means all. Dark also takes extra dark">
              <div className="flex gap-1.5">
                {DEPTHS.map(d => (
                  <button key={d} type="button" aria-pressed={depths.includes(d)} onClick={() => setDepths(x => (x.includes(d) ? x.filter(y => y !== d) : [...x, d]))}
                    className={depths.includes(d) ? "rounded-md px-2 py-1 text-[12px] capitalize ring-1 ring-stone-500 bg-stone-700 text-stone-100" : "rounded-md px-2 py-1 text-[12px] capitalize ring-1 ring-stone-700 text-stone-400"}>{d}</button>
                ))}
              </div>
            </Field>
            <Field label="Steps this machine does" className="col-span-2">
              <div className="flex flex-wrap gap-1.5">
                {STEPS.map(s => (
                  <button key={s} type="button" aria-pressed={steps.includes(s)} onClick={() => setSteps(x => (x.includes(s) ? x.filter(y => y !== s) : [...x, s]))}
                    className={steps.includes(s) ? "rounded-md px-2 py-1 text-[12px] ring-1 ring-stone-500 bg-stone-700 text-stone-100" : "rounded-md px-2 py-1 text-[12px] ring-1 ring-stone-700 text-stone-400 hover:text-stone-100"}>{STEP_LABELS[s]}</button>
                ))}
              </div>
            </Field>
          </div>
        </div>
        {wc && (
          <Field label="Status" hint="Inactive ones cannot be planned.">
            <SelectField inset value={f.status} onChange={e => set("status", e.target.value)}><option>Active</option><option>Inactive</option></SelectField>
          </Field>
        )}
        <p className={t.hint}>A rate change applies to orders planned after it. An order already planned keeps the rates it was costed at.</p>
      </div>
    </Drawer>
  );
}
