"use client";

/**
 * Customer materials: the kinds of goods your customers send you (their fabric, their parts). They are items, but never yours to buy,
 * sell or cost, so they are kept out of Products & Services and every item picker, and live here. Receiving customer goods picks from this list.
 */

import { useEffect, useMemo, useState } from "react";
import { Plus, RefreshCw } from "lucide-react";
import {
  useListView, ListPage, ListPageHeader, ListToolbar, ListChips, ListScroll, ListHead, ListFoot,
  listTable, listRow, type ListColumn,
} from "@/components/list-view";
import { Button, Toast } from "@/components/ui";
import { Drawer, DrawerFooter, Field, SelectField, controlInset } from "@/components/form-kit";
import { UOMS } from "@/lib/inventory/uom";
import { kindOf } from "@/lib/inventory/item-kinds";

type Row = { id: string; name: string; code: string | null; category: string | null; baseUom: string | null; status: string };
type Choice = { id: string; name: string };

export function CustomerMaterials() {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [open, setOpen] = useState<"new" | "existing" | null>(null);
  const [toast, setToast] = useState<any>(null);

  async function load() {
    const r = await fetch("/api/inventory/items?customerMaterial=only");
    const d = await r.json().catch(() => []);
    setRows(Array.isArray(d) ? d : []);
  }
  useEffect(() => { load(); }, []);

  const list = rows ?? [];
  const COLS = useMemo<ListColumn<Row>[]>(() => [
    { key: "name", label: "Material", sort: r => r.name, filter: { kind: "text", value: r => `${r.name} ${r.code ?? ""}` } },
    { key: "code", label: "Code", sort: r => r.code ?? "", filter: { kind: "text", value: r => r.code ?? "" } },
    { key: "category", label: "Category", sort: r => r.category ?? "", filter: { kind: "multi", value: r => r.category ?? "None" } },
    { key: "unit", label: "Unit", sort: r => r.baseUom ?? "" },
    { key: "status", label: "Status", sort: r => r.status, filter: { kind: "multi", value: r => r.status } },
  ], []);
  const lv = useListView(list, COLS, { storageKey: "customer-materials", defaultSort: "name" });

  async function release(r: Row) {
    const res = await fetch(`/api/inventory/items/${r.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ customerMaterial: false }) });
    const d = await res.json().catch(() => ({}));
    setToast(res.ok ? { message: `${r.name} is an ordinary item again.`, type: "success" } : { message: d?.error || "Could not change it", type: "error" });
    if (res.ok) load();
  }

  return (
    <ListPage>
      <ListPageHeader title="Customer materials" subtitle="The goods your customers send you, such as their fabric. They are held for the customer, never bought, sold or costed, and never appear in Products & Services.">
        <button onClick={load} className="p-2 rounded-lg hover:bg-stone-800 text-stone-500" title="Refresh"><RefreshCw size={15} className={rows === null ? "animate-spin" : ""} /></button>
        <button onClick={() => setOpen("existing")} className="h-8 px-3 rounded-md text-[12px] ring-1 ring-stone-700 bg-stone-800 text-stone-300 hover:text-stone-100">Move an existing item here</button>
        <Button icon={Plus} onClick={() => setOpen("new")}>New material</Button>
      </ListPageHeader>

      {rows === null ? <p className="px-4 py-8 text-center text-[13px] text-stone-500">Loading…</p> : (
        <>
          <ListToolbar lv={lv} noun="material" plural="materials" />
          <ListChips lv={lv} />
          <ListScroll lv={lv} empty={list.length === 0 ? "No customer materials yet. Add the kinds of goods your customers send you, then receive them under Customer-Owned Stock." : "No materials match the current filters."}>
            <table className={listTable}>
              <ListHead lv={lv} />
              <tbody>
                {lv.rows.map(r => (
                  <tr key={r.id} className={listRow()}>
                    <td className="px-2 py-2 text-stone-100 font-medium">{r.name}</td>
                    <td className="px-2 py-2 font-mono text-[12px] text-stone-400">{r.code ?? "—"}</td>
                    <td className="px-2 py-2 text-stone-400">{r.category ?? "—"}</td>
                    <td className="px-2 py-2 text-stone-400">{r.baseUom ?? "—"}</td>
                    <td className="px-2 py-2 text-stone-300">
                      {r.status}
                      <button onClick={() => release(r)} className="ml-3 text-[11px] text-stone-500 hover:text-stone-200" title="Make this an ordinary item again">Make ordinary</button>
                    </td>
                  </tr>
                ))}
              </tbody>
              {lv.rows.length > 0 && <ListFoot lv={lv} noun="material" plural="materials" />}
            </table>
          </ListScroll>
        </>
      )}

      {open === "new" && <NewMaterial onClose={() => setOpen(null)} onDone={name => { setOpen(null); setToast({ message: `${name} added.`, type: "success" }); load(); }} />}
      {open === "existing" && <MoveExisting onClose={() => setOpen(null)} onDone={name => { setOpen(null); setToast({ message: `${name} moved here.`, type: "success" }); load(); }} />}
      <Toast toast={toast} onClose={() => setToast(null)} />
    </ListPage>
  );
}

function NewMaterial({ onClose, onDone }: { onClose: () => void; onDone: (name: string) => void }) {
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  const [category, setCategory] = useState("");
  const [baseUom, setBaseUom] = useState("kg");
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function save() {
    if (!name.trim()) { setErr("Give the material a name."); return; }
    setSaving(true); setErr(null);
    try {
      const res = await fetch("/api/inventory/items", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name, code, category, baseUom, customerMaterial: true }) });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d?.error || "Could not add the material");
      onDone(name.trim());
    } catch (e: any) { setErr(e.message); } finally { setSaving(false); }
  }

  return (
    <Drawer title="New customer material" subtitle="A kind of goods your customers send you. It is held for them and never appears in Products & Services." onClose={onClose}
      footer={<DrawerFooter saving={saving} onClose={onClose} onSave={save} saveLabel="Add material" err={err} />}>
      <div className="space-y-4">
        <Field label="Name" required hint="For example the fabric as the customer names it"><input className={controlInset} value={name} onChange={e => setName(e.target.value)} autoFocus /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Code"><input className={controlInset} value={code} onChange={e => setCode(e.target.value)} /></Field>
          <Field label="Category"><input className={controlInset} value={category} onChange={e => setCategory(e.target.value)} /></Field>
        </div>
        <Field label="Counted in" hint="Quantities are tracked in this unit">
          <SelectField inset value={baseUom} onChange={e => setBaseUom(e.target.value)}>
            {UOMS.map(u => <option key={u.code} value={u.code}>{u.name} ({u.code})</option>)}
          </SelectField>
        </Field>
      </div>
    </Drawer>
  );
}

function MoveExisting({ onClose, onDone }: { onClose: () => void; onDone: (name: string) => void }) {
  const [items, setItems] = useState<Choice[]>([]);
  const [id, setId] = useState("");
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    fetch("/api/inventory/items").then(r => r.json()).then(d => setItems((Array.isArray(d) ? d : []).filter((i: any) => kindOf(i.productType).tracked).map((i: any) => ({ id: i.id, name: i.name })))).catch(() => {});
  }, []);

  async function save() {
    if (!id) { setErr("Choose the item to move."); return; }
    setSaving(true); setErr(null);
    try {
      const res = await fetch(`/api/inventory/items/${id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ customerMaterial: true }) });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d?.error || "Could not move the item");
      onDone(items.find(i => i.id === id)?.name ?? "The item");
    } catch (e: any) { setErr(e.message); } finally { setSaving(false); }
  }

  return (
    <Drawer title="Move an existing item here" subtitle="For an item that was set up as a product but is really a customer's goods. It leaves Products & Services. It cannot move while it holds stock of your own." onClose={onClose}
      footer={<DrawerFooter saving={saving} onClose={onClose} onSave={save} saveLabel="Move it here" err={err} />}>
      <Field label="Item" required>
        <SelectField inset value={id} onChange={e => setId(e.target.value)}>
          <option value="">Choose…</option>
          {items.map(i => <option key={i.id} value={i.id}>{i.name}</option>)}
        </SelectField>
      </Field>
    </Drawer>
  );
}
