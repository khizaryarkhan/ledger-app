"use client";

/**
 * Customer materials: the kinds of goods your customers send you (their fabric, their parts). The screen IS the Products & Services
 * register in its customer mode (components/products-register.tsx), so the two look and work the same. An item here is never yours to
 * buy, sell or cost, and it does not turn back into a raw material or anything else.
 */

import { useEffect, useState } from "react";
import { Toast } from "@/components/ui";
import { Drawer, DrawerFooter, Field, SelectField } from "@/components/form-kit";
import { ProductsRegister } from "@/components/products-register";
import { kindOf } from "@/lib/inventory/item-kinds";

type Choice = { id: string; name: string };

export function CustomerMaterials() {
  const [moving, setMoving] = useState(false);
  const [toast, setToast] = useState<any>(null);
  // The register reloads by remounting after a move, so the moved item appears.
  const [version, setVersion] = useState(0);

  return (
    <>
      <ProductsRegister key={version} customerMaterials actions={() => (
        <button onClick={() => setMoving(true)} className="h-8 px-3 rounded-md text-[12px] ring-1 ring-stone-700 bg-stone-800 text-stone-300 hover:text-stone-100">Move an existing item here</button>
      )} />
      {moving && <MoveExisting onClose={() => setMoving(false)} onDone={name => { setMoving(false); setToast({ message: `${name} moved here.`, type: "success" }); setVersion(v => v + 1); }} />}
      {toast && <Toast message={toast.message} type={toast.type} onClose={() => setToast(null)} />}
    </>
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
    <Drawer title="Move an existing item here" subtitle="For an item that was set up as a product but is really a customer's goods. It leaves Products & Services for good: this cannot be undone. It cannot move while it holds stock of your own." onClose={onClose}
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
