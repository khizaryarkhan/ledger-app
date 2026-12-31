"use client";

/**
 * Service rates: what a customer is charged for the work done on goods they own. Each rule names a service to bill (never a stocked
 * item), a rate per unit of the quantity delivered or received, and optionally a minimum charge. A rule may be for one customer
 * and/or one kind of goods, or for everyone; the most specific rule wins. Rules are a price list: changing one never changes an
 * invoice already made.
 */

import { useCallback, useEffect, useState } from "react";
import { Trash2 } from "lucide-react";
import { Button } from "@/components/ui";
import { CellSelect, Drawer, Field, Section, SelectField, controlInset, th, t } from "@/components/form-kit";
import { CustomerField, withCustomer } from "@/components/customer-field";
import { ServiceDrawer } from "@/components/customer-stock/service-drawer";
import { askConfirm } from "@/lib/dialogs";
import { fmt } from "@/lib/format";
import { itemCanBeSold, kindOf } from "@/lib/inventory/item-kinds";
import { RATE_BASES, workLabel } from "@/lib/dyeing/rates";
import { PROCESSES } from "@/lib/dyeing/receiving";
import { COLOURS, DEPTHS } from "@/lib/dyeing/shades";

const title = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

type Rate = {
  id: string; partyId: string | null; partyName: string | null; goodsItemId: string | null; goodsName: string | null; colour: string | null; depth: string | null; process: string | null; serviceItemId: string; serviceName: string | null;
  basis: string; rate: number; minCharge: number | null; status: string; note: string | null;
};
type Pick = { id: string; name: string };

export function RatesDrawer({ onClose }: { onClose: () => void }) {
  const [rates, setRates] = useState<Rate[] | null>(null);
  const [services, setServices] = useState<Pick[]>([]);
  const [goods, setGoods] = useState<Pick[]>([]);
  const [parties, setParties] = useState<Pick[]>([]);
  const [f, setF] = useState({ partyId: "", goodsItemId: "", colour: "", depth: "", process: "", serviceItemId: "", basis: "qty_out", rate: "", minCharge: "" });
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function load() {
    const r = await fetch("/api/customer-stock/rates");
    const d = await r.json().catch(() => []);
    setRates(Array.isArray(d) ? d : []);
  }
  const [newService, setNewService] = useState(false);
  const loadServices = useCallback(() => fetch("/api/inventory/items").then(r => r.json()).then(d => {
      const items: any[] = Array.isArray(d) ? d.filter((i: any) => i.status !== "Inactive") : [];
      setServices(items.filter(i => !kindOf(i.productType).tracked && itemCanBeSold(i) && i.incomeAccountId).map(i => ({ id: i.id, name: i.name })));
    }).catch(() => setErr("Could not load the services.")), []);
  useEffect(() => {
    load(); loadServices();
    // The goods a rate can name are the customers' materials, which the ordinary item list leaves out.
    fetch("/api/inventory/items?customerMaterial=only").then(r => r.json()).then(d => {
      setGoods((Array.isArray(d) ? d : []).filter((i: any) => i.status !== "Inactive").map((i: any) => ({ id: i.id, name: i.name })));
    }).catch(() => {});
    fetch("/api/customers").then(r => r.json()).then(d => setParties(Array.isArray(d) ? d.map((p: any) => ({ id: p.id, name: p.name })).sort((a: Pick, b: Pick) => a.name.localeCompare(b.name)) : [])).catch(() => {});
  }, []);

  async function call(url: string, method: string, body?: unknown) {
    setErr(null); setBusy(true);
    const r = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    const d = await r.json().catch(() => ({}));
    setBusy(false);
    if (!r.ok) { setErr(d?.error || "That did not work."); return false; }
    await load();
    return true;
  }
  async function add() {
    const ok = await call("/api/customer-stock/rates", "POST", {
      partyId: f.partyId || null, goodsItemId: f.goodsItemId || null, colour: f.colour || null, depth: f.depth || null, process: f.process || null, serviceItemId: f.serviceItemId, basis: f.basis,
      rate: f.rate === "" ? null : Number(f.rate), minCharge: f.minCharge === "" ? null : Number(f.minCharge),
    });
    if (ok) setF(p => ({ ...p, rate: "", minCharge: "" }));
  }
  async function remove(r: Rate) {
    if (!await askConfirm("Remove this price? Invoices already made keep what they charged.")) return;
    await call(`/api/customer-stock/rates/${r.id}`, "DELETE");
  }

  return (
    <Drawer title="Prices" size="2xl" onClose={onClose}
      subtitle="Your price per kg. When two prices fit a job, the one made for that customer wins, then fabric, dye method, basic colour and depth."
      footer={<div className="flex items-center justify-between gap-3 px-5 py-3"><span className="text-[12px] text-rose-400">{err}</span><Button variant="ghost" onClick={onClose}>Close</Button></div>}>
      <div className="space-y-6">
        <Section title="Your prices">
          {rates === null ? <p className="text-[13px] text-stone-500">Loading…</p> : rates.length === 0 ? <p className={t.secondary}>None yet. Add one below: goods can be invoiced only when they have a price.</p> : (
            <div className="rounded-lg border border-stone-800 overflow-hidden">
              <table className="w-full text-[12px]">
                <thead><tr className="border-b border-stone-800"><th className={th}>Customer</th><th className={th}>Fabric</th><th className={th}>Work</th><th className={th}>Shown on the invoice as</th><th className={th}>Charged on</th><th className={`${th} text-right`}>Price</th><th className={`${th} text-right`}>Minimum</th><th className={th}>Status</th><th className="w-16" /></tr></thead>
                <tbody>
                  {rates.map(r => (
                    <tr key={r.id} className={`border-b border-stone-800/60 last:border-0 ${r.status === "Inactive" ? "opacity-50" : ""}`}>
                      <td className="px-2.5 py-1.5 text-stone-200">{r.partyName ?? <span className="text-stone-500">Everyone</span>}</td>
                      <td className="px-2.5 py-1.5 text-stone-300">{r.goodsName ?? <span className="text-stone-500">Any fabric</span>}</td>
                      <td className="px-2.5 py-1.5 text-stone-300">{title(workLabel(r)) || <span className="text-stone-500">Any work</span>}</td>
                      <td className="px-2.5 py-1.5 text-stone-300">{r.serviceName}</td>
                      <td className="px-2.5 py-1.5 text-stone-400">{(RATE_BASES as Record<string, string>)[r.basis] ?? r.basis}</td>
                      <td className="px-2.5 py-1.5 text-right tabular-nums text-stone-200">{fmt.num2(r.rate)}</td>
                      <td className="px-2.5 py-1.5 text-right tabular-nums text-stone-400">{r.minCharge == null ? "—" : fmt.num2(r.minCharge)}</td>
                      <td className="px-2.5 py-1.5">
                        <button disabled={busy} onClick={() => call(`/api/customer-stock/rates/${r.id}`, "PUT", { status: r.status === "Active" ? "Inactive" : "Active" })} className={`text-[12px] ${r.status === "Active" ? "text-emerald-400" : "text-stone-500"} hover:underline`}>{r.status}</button>
                      </td>
                      <td className="px-1"><button onClick={() => remove(r)} className="p-1 text-stone-600 hover:text-rose-400" aria-label="Remove price"><Trash2 size={13} /></button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Section>

        <Section title="Add a price" desc="One price for everyone is enough to start. Fill in the rest only where a price is different.">
          <div className="grid grid-cols-2 gap-4">
            <CustomerField empty="Everyone" parties={parties} value={f.partyId} onChange={partyId => setF(p => ({ ...p, partyId }))} onAdded={p => setParties(ps => withCustomer(ps, p))} />
            <Field label="Fabric"><SelectField inset value={f.goodsItemId} onChange={e => setF(p => ({ ...p, goodsItemId: e.target.value }))}><option value="">Any fabric</option>{goods.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</SelectField></Field>
            <Field label="Dye method"><SelectField inset value={f.process} onChange={e => setF(p => ({ ...p, process: e.target.value }))}><option value="">Any method</option>{PROCESSES.map(p => <option key={p} value={p}>{p}</option>)}</SelectField></Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Depth"><SelectField inset value={f.depth} onChange={e => setF(p => ({ ...p, depth: e.target.value }))}><option value="">Any</option>{DEPTHS.map(d => <option key={d} value={d}>{title(d)}</option>)}</SelectField></Field>
              <Field label="Basic colour"><SelectField inset value={f.colour} onChange={e => setF(p => ({ ...p, colour: e.target.value }))}><option value="">Any</option>{COLOURS.map(c => <option key={c} value={c}>{title(c)}</option>)}</SelectField></Field>
            </div>
            <Field label="Shown on the invoice as" required hint={<button type="button" className="text-[12px] text-sky-400 hover:underline" onClick={() => setNewService(true)}>New service, such as Dyeing charges</button>}>
              <SelectField inset value={f.serviceItemId} onChange={e => setF(p => ({ ...p, serviceItemId: e.target.value }))}><option value="">{services.length ? "Choose…" : "Make a new service first"}</option>{services.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</SelectField>
            </Field>
            <Field label="Charged on"><CellSelect value={f.basis} onChange={e => setF(p => ({ ...p, basis: e.target.value }))}>{Object.entries(RATE_BASES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</CellSelect></Field>
            <Field label="Price per kg" required><input inputMode="decimal" className={controlInset} value={f.rate} onChange={e => setF(p => ({ ...p, rate: e.target.value }))} /></Field>
            <Field label="Minimum charge" hint="Optional. Charged when the kilos come to less."><input inputMode="decimal" className={controlInset} value={f.minCharge} onChange={e => setF(p => ({ ...p, minCharge: e.target.value }))} /></Field>
          </div>
          <div className="pt-2"><Button disabled={busy || !f.serviceItemId || f.rate === ""} onClick={add}>Add price</Button></div>
        </Section>
      </div>
      {newService && <ServiceDrawer onClose={() => setNewService(false)} onCreated={id => { setNewService(false); loadServices(); setF(p => ({ ...p, serviceItemId: id })); }} />}
    </Drawer>
  );
}
