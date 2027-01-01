"use client";

/** Enter or change a customer's order: its fabrics, then the colours down and the kg of each fabric across. Moves no stock. */

import { useCallback, useEffect, useState, type ClipboardEvent } from "react";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui";
import { CalcInput, Drawer, DrawerFooter, Field, Section, SelectField, controlInset } from "@/components/form-kit";
import { MaterialDrawer } from "@/components/customer-stock/material-drawer";
import { CREATE_NEW } from "@/components/create-new";
import { CustomerField, withCustomer } from "@/components/customer-field";
import { ShadesDrawer } from "@/components/customer-stock/shades-drawer";
import { usualProcesses, type MaterialSpec } from "@/lib/dyeing/material-spec";
import { ProcessPicker } from "@/components/dye-lots/process-picker";
import { fmt, localToday } from "@/lib/format";
import { FINISHES } from "@/lib/dyeing/receiving";
import { LAB_DIPS, LAB_DIP_LABELS, kg2 } from "@/lib/dyeing/dye-lot";
import { MAX_FABRICS, cellKg, orderError } from "@/lib/dyeing/orders";
import type { CustomerOrder } from "@/lib/dyeing/orders-server";

type Named = { id: string; name: string };
type Fabric = { key: string; id: string | null; itemId: string; styleNo: string; reqGsm: string; reqWidth: string; reqWidthForm: string; processes: string[]; finishes: string[]; more: boolean };
type Colour = { key: string; id: string | null; shadeId: string; labDip: string; expectedDate: string; kg: Record<string, string> };

const newKey = () => crypto.randomUUID();
const newFabric = (): Fabric => ({ key: newKey(), id: null, itemId: "", styleNo: "", reqGsm: "", reqWidth: "", reqWidthForm: "open", processes: [], finishes: [], more: false });
const newColour = (): Colour => ({ key: newKey(), id: null, shadeId: "", labDip: "pending", expectedDate: "", kg: {} });
const str = (v: number | null) => (v == null ? "" : String(v));
const link = "text-[12px] text-sky-400 hover:underline";
const byName = (a: Named, b: Named) => a.name.localeCompare(b.name);

export function OrderDrawer({ order, onClose, onDone }: { order?: CustomerOrder; onClose: () => void; onDone: (id: string, message: string) => void }) {
  const [parties, setParties] = useState<Named[]>([]);
  const [items, setItems] = useState<(Named & { materialSpec?: MaterialSpec | null })[]>([]);
  const [shades, setShades] = useState<Named[]>([]);
  const [head, setHead] = useState({
    partyId: order?.partyId ?? "", customerRef: order?.customerRef ?? "", orderDate: order?.orderDate ?? localToday(), expectedDate: order?.expectedDate ?? "", note: order?.note ?? "",
  });
  const [fabrics, setFabrics] = useState<Fabric[]>(() => order ? order.fabrics.map(f => ({
    key: f.id, id: f.id, itemId: f.itemId, styleNo: f.styleNo ?? "", reqGsm: str(f.reqGsm), reqWidth: str(f.reqWidth), reqWidthForm: f.reqWidthForm ?? "open",
    processes: f.processes ?? [], finishes: f.finishes ?? [], more: false,
  })) : [newFabric()]);
  const [colours, setColours] = useState<Colour[]>(() => order ? order.colours.map(c => ({
    key: c.id, id: c.id, shadeId: c.shadeId, labDip: c.labDip ?? "", expectedDate: c.ownDate ?? "", kg: Object.fromEntries(c.lines.map(l => [l.fabricId, String(l.ordered)])),
  })) : [newColour()]);
  const [materialFor, setMaterialFor] = useState<string | null>(null);
  const [shadeFor, setShadeFor] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const list = useCallback(async (url: string, what: string): Promise<any[]> => {
    const d = await fetch(url).then(r => r.json()).catch(() => null);
    if (!Array.isArray(d)) { setErr(`Could not load the ${what}.`); return []; }
    return d;
  }, []);
  const loadItems = useCallback(async () => {
    const all = await list("/api/inventory/items?customerMaterial=only", "materials");
    setItems(all.filter(i => i.status !== "Inactive" || order?.fabrics.some(f => f.itemId === i.id)).map(i => ({ id: i.id, name: i.name, materialSpec: i.materialSpec })).sort(byName));
  }, [list, order]);
  const loadShades = useCallback(async (partyId: string) => {
    setShades(partyId ? (await list(`/api/customer-stock/shades?partyId=${partyId}`, "shades")).map(s => ({ id: s.id, name: s.name })) : []);
  }, [list]);
  useEffect(() => { list("/api/customers", "customers").then(d => setParties(d.map(p => ({ id: p.id, name: p.name })).sort(byName))); loadItems(); }, [list, loadItems]);
  useEffect(() => { loadShades(head.partyId); }, [head.partyId, loadShades]);

  // A message about the form is out of date as soon as the form changes.
  useEffect(() => { setErr(null); }, [head, fabrics, colours]);

  const setH = (p: Partial<typeof head>) => setHead(h => ({ ...h, ...p }));
  const setF = (k: string, p: Partial<Fabric>) => setFabrics(fs => fs.map(f => (f.key === k ? { ...f, ...p } : f)));
  const setC = (k: string, p: Partial<Colour>) => setColours(cs => cs.map(c => (c.key === k ? { ...c, ...p } : c)));
  const setKg = (ck: string, fk: string, v: string) => setColours(cs => cs.map(c => (c.key === ck ? { ...c, kg: { ...c.kg, [fk]: v } } : c)));
  /** A block copied from Excel fills the cells from here to the right and down, over the colours already listed. */
  function pasteKg(e: ClipboardEvent, ci: number, fi: number) {
    const rows = e.clipboardData.getData("text").replace(/\r/g, "").replace(/\n+$/, "").split("\n").map(r => r.split("\t"));
    if (rows.length === 1 && rows[0].length === 1) return;
    e.preventDefault();
    setColours(cs => cs.map((c, i) => {
      const row = rows[i - ci];
      if (!row) return c;
      const got = row.flatMap((v, j) => (fabrics[fi + j] ? [[fabrics[fi + j].key, v.replace(/[,\s]/g, "")]] : []));
      return { ...c, kg: { ...c.kg, ...Object.fromEntries(got) } };
    }));
  }

  /** Fabric already received keeps its material, shade and customer: the server refuses a change, so the field says so first. */
  const arrived = (at: { fabricId?: string | null; colourId?: string | null }) => !!order?.colours.some(c =>
    (at.colourId === undefined || c.id === at.colourId) && c.lines.some(l => l.received > 0 && (at.fabricId === undefined || l.fabricId === at.fabricId)));
  const nameOf = (f: Fabric, i: number) => items.find(x => x.id === f.itemId)?.name ?? `Fabric ${i + 1}`;
  const rowTotal = (c: Colour) => kg2(fabrics.reduce((s, f) => s + (cellKg(c.kg[f.key]) || 0), 0));
  const colTotal = (f: Fabric) => kg2(colours.reduce((s, c) => s + (cellKg(c.kg[f.key]) || 0), 0));

  async function save() {
    if (saving) return;
    // A row nobody filled in is not a colour, so it never stands in the way of saving.
    const used = colours.filter(c => c.id || c.shadeId || c.expectedDate || fabrics.some(f => (c.kg[f.key] ?? "").trim()));
    const payload = {
      ...head, updatedAt: order?.updatedAt,
      fabrics: fabrics.map(f => ({ id: f.id, itemId: f.itemId, styleNo: f.styleNo, reqGsm: f.reqGsm, reqWidth: f.reqWidth, reqWidthForm: f.reqWidthForm, processes: f.processes, finishes: f.finishes })),
      colours: (used.length ? used : colours).map(c => ({ id: c.id, shadeId: c.shadeId, labDip: c.labDip || null, expectedDate: c.expectedDate || null, kg: fabrics.map(f => c.kg[f.key] ?? "") })),
    };
    const why = orderError(payload);
    if (why) return setErr(why);
    setSaving(true); setErr(null);
    try {
      const res = await fetch(order ? `/api/customer-stock/orders/${order.id}` : "/api/customer-stock/orders",
        { method: order ? "PUT" : "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d?.error || "Could not save the order");
      onDone(d.id, order ? "Order changed" : `Order ${d.orderNo} saved`);
    } catch (e) { setErr(e instanceof Error ? e.message : "Could not save the order"); setSaving(false); }
  }

  const customerFixed = arrived({});
  return (
    <>
      <Drawer size="2xl" title={order ? `Change order ${order.orderNo}` : "New customer order"} subtitle="What the customer wants dyed. The fabric is received against it when it arrives." onClose={onClose}
        footer={<DrawerFooter saving={saving} onClose={onClose} onSave={save} saveLabel={order ? "Save changes" : "Save order"} err={err} />}>
        <div className="space-y-6">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <CustomerField required className="col-span-2" parties={parties} value={head.partyId} disabled={customerFixed} onAdded={p => setParties(ps => withCustomer(ps, p))}
              onChange={partyId => { setH({ partyId }); setColours(cs => cs.map(c => ({ ...c, shadeId: "" }))); }} />
            <Field label="Customer's order no." className="col-span-2" hint="Their PDO or purchase order number"><input className={controlInset} value={head.customerRef} onChange={e => setH({ customerRef: e.target.value })} /></Field>
            <Field label="Order date" required><input type="date" className={controlInset} value={head.orderDate} onChange={e => setH({ orderDate: e.target.value })} /></Field>
            <Field label="Expected Completion Date"><input type="date" className={controlInset} value={head.expectedDate} onChange={e => setH({ expectedDate: e.target.value })} /></Field>
            <Field label="Remarks" className="col-span-2"><input className={controlInset} value={head.note} onChange={e => setH({ note: e.target.value })} /></Field>
          </div>

          <Section title="Fabrics">
            <div className="space-y-2">
              {fabrics.map((f, i) => {
                const here = !!f.id && arrived({ fabricId: f.id });
                return (
                  <div key={f.key} className="rounded-lg border border-stone-800 p-3 space-y-3">
                    <div className="grid grid-cols-12 gap-3 items-end">
                      <Field label={`Fabric ${i + 1}`} required className="col-span-5">
                        <SelectField inset value={f.itemId} disabled={here} onChange={e => (e.target.value === CREATE_NEW ? setMaterialFor(f.key) : setF(f.key, { itemId: e.target.value }))}>
                          <option value="">Choose…</option>
                          {items.map(x => <option key={x.id} value={x.id}>{x.name}</option>)}
                          <option value={CREATE_NEW}>+ Add new fabric or trim…</option>
                        </SelectField>
                      </Field>
                      <Field label="Style no." className="col-span-2"><input className={controlInset} value={f.styleNo} onChange={e => setF(f.key, { styleNo: e.target.value })} /></Field>
                      <Field label="GSM" className="col-span-1"><input inputMode="decimal" className={controlInset} value={f.reqGsm} onChange={e => setF(f.key, { reqGsm: e.target.value })} /></Field>
                      <Field label="Width (in)" className="col-span-2 sm:col-span-3">
                        <div className="flex gap-1.5">
                          <input inputMode="decimal" className={`${controlInset} min-w-0 flex-1`} value={f.reqWidth} onChange={e => setF(f.key, { reqWidth: e.target.value })} />
                          <div className="w-24 shrink-0">
                            <SelectField inset aria-label="Tube or open" value={f.reqWidthForm} onChange={e => setF(f.key, { reqWidthForm: e.target.value })}>
                              <option value="open">Open</option><option value="tube">Tube</option>
                            </SelectField>
                          </div>
                        </div>
                      </Field>
                      <div className="col-span-1 pb-1.5 text-right">
                        {fabrics.length > 1 && !here && (
                          <button type="button" title="Remove this fabric" aria-label={`Remove fabric ${i + 1}`} onClick={() => setFabrics(fs => fs.filter(x => x.key !== f.key))}
                            className="p-1.5 rounded-md text-stone-500 hover:text-rose-400 hover:bg-stone-800"><Trash2 size={14} /></button>
                        )}
                      </div>
                    </div>
                    <div className="flex gap-4">
                      <button type="button" className={link} aria-expanded={f.more} onClick={() => setF(f.key, { more: !f.more })}>
                        {f.more ? "Hide process and treatments" : [...f.processes, ...f.finishes].join(", ") || "Add process and treatments"}
                      </button>
                    </div>
                    {f.more && (
                      <div className="space-y-2 text-[12px]">
                        <ProcessPicker usual={usualProcesses(items.find(x => x.id === f.itemId)?.materialSpec?.fibres)} value={f.processes} onChange={processes => setF(f.key, { processes })} />
                        <div className="flex flex-wrap gap-x-4 gap-y-1 text-stone-300">
                          {FINISHES.map(x => (
                            <label key={x} className="flex items-center gap-1.5">
                              <input type="checkbox" checked={f.finishes.includes(x)} onChange={e => setF(f.key, { finishes: e.target.checked ? [...f.finishes, x] : f.finishes.filter(y => y !== x) })} />{x}
                            </label>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
              {fabrics.length < MAX_FABRICS && (
                <Button size="sm" variant="ghost" icon={Plus} onClick={() => setFabrics(fs => [...fs, { ...newFabric(), styleNo: fs[fs.length - 1]?.styleNo ?? "", processes: fs[fs.length - 1]?.processes ?? [] }])}>Add a fabric (rib, collar…)</Button>
              )}
            </div>
          </Section>

          <Section title="Colours and kg">
            <p className="text-[12px] text-stone-400">Kg of grey fabric. Leave a cell empty when a colour does not use that fabric. A block of figures copied from Excel can be pasted into a cell.</p>
            <div className="overflow-x-auto rounded-lg border border-stone-800">
              <table className="w-full text-[13px]">
                <thead>
                  <tr className="border-b border-stone-800 text-left text-[12px] text-stone-300">
                    <th className="px-2 py-2 font-semibold min-w-[170px]">Colour</th>
                    <th className="px-2 py-2 font-semibold min-w-[130px]">Lab dip</th>
                    <th className="px-2 py-2 font-semibold">Due, if different</th>
                    {fabrics.map((f, i) => <th key={f.key} className="px-2 py-2 font-semibold text-right min-w-[96px] max-w-[160px]"><span className="block truncate" title={nameOf(f, i)}>{nameOf(f, i)}</span></th>)}
                    <th className="px-2 py-2 font-semibold text-right">Total</th><th />
                  </tr>
                </thead>
                <tbody>
                  {colours.map((c, ci) => {
                    const here = !!c.id && arrived({ colourId: c.id });
                    return (
                      <tr key={c.key} className="border-b border-stone-800/60">
                        <td className="px-2 py-1.5">
                          <SelectField inset aria-label={`Colour ${ci + 1}`} disabled={!head.partyId || here} value={c.shadeId}
                            onChange={e => (e.target.value === CREATE_NEW ? setShadeFor(c.key) : setC(c.key, { shadeId: e.target.value, ...(c.id ? { labDip: "pending" } : {}) }))}>
                            <option value="">{head.partyId ? "Choose…" : "Customer first"}</option>
                            {shades.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
                            {head.partyId && <option value={CREATE_NEW}>+ Add new colour…</option>}
                          </SelectField>
                        </td>
                        <td className="px-2 py-1.5">
                          {c.id ? <span className="text-stone-300" title="Change it on the order page">{LAB_DIP_LABELS[c.labDip as keyof typeof LAB_DIP_LABELS] ?? "Not stated"}</span> : (
                            <SelectField inset aria-label={`Lab dip of colour ${ci + 1}`} value={c.labDip} onChange={e => setC(c.key, { labDip: e.target.value })}>
                              <option value="">Not stated</option>
                              {LAB_DIPS.map(d => <option key={d} value={d}>{LAB_DIP_LABELS[d]}</option>)}
                            </SelectField>
                          )}
                        </td>
                        <td className="px-2 py-1.5"><input type="date" aria-label={`Completion date of colour ${ci + 1}`} className={controlInset} value={c.expectedDate} onChange={e => setC(c.key, { expectedDate: e.target.value })} /></td>
                        {fabrics.map((f, fi) => (
                          <td key={f.key} className="px-2 py-1.5" onPaste={e => pasteKg(e, ci, fi)}>
                            <CalcInput className={`${controlInset} text-right`} value={c.kg[f.key] ?? ""} onChange={v => setKg(c.key, f.key, v)} aria-label={`Kg of ${nameOf(f, fi)}, colour ${ci + 1}`} />
                          </td>
                        ))}
                        <td className="px-2 py-1.5 text-right tabular-nums text-stone-100">{fmt.weight(rowTotal(c))}</td>
                        <td className="px-1 py-1.5">
                          {colours.length > 1 && !here && (
                            <button type="button" title="Remove this colour" aria-label={`Remove colour ${ci + 1}`} onClick={() => setColours(cs => cs.filter(x => x.key !== c.key))}
                              className="p-1.5 rounded-md text-stone-500 hover:text-rose-400 hover:bg-stone-800"><Trash2 size={14} /></button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot>
                  <tr className="text-stone-100 font-semibold tabular-nums">
                    <td className="px-2 py-2" colSpan={3}>{colours.length} colour{colours.length === 1 ? "" : "s"}</td>
                    {fabrics.map(f => <td key={f.key} className="px-2 py-2 text-right">{fmt.weight(colTotal(f))}</td>)}
                    <td className="px-2 py-2 text-right">{fmt.weight(kg2(colours.reduce((s, c) => s + rowTotal(c), 0)))}</td><td />
                  </tr>
                </tfoot>
              </table>
            </div>
            <Button size="sm" variant="ghost" icon={Plus} onClick={() => setColours(cs => [...cs, newColour()])}>Add a colour</Button>
          </Section>
        </div>
      </Drawer>
      {/* After the drawer in the DOM, so they open on top of it. */}
      {materialFor && (
        <MaterialDrawer picking onClose={() => setMaterialFor(null)}
          onSaved={async id => { const at = materialFor; setMaterialFor(null); await loadItems(); if (id) setF(at, { itemId: id }); }} />
      )}
      {shadeFor && head.partyId && (
        <ShadesDrawer partyId={head.partyId} onClose={() => setShadeFor(null)}
          onCreated={async id => { const at = shadeFor; setShadeFor(null); await loadShades(head.partyId); setC(at, { shadeId: id }); }} />
      )}
    </>
  );
}
