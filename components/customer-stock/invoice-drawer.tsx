"use client";

/**
 * Invoice the work done on delivered goods. The preview is the server's own plan (the same one that posts), shown before anything is
 * created: the service lines, the amount, goods that have no rate, and anything else that stops it. Posting makes an ordinary
 * invoice; the deliveries are then marked invoiced, and deleting that invoice frees them again.
 */

import { useEffect, useState } from "react";
import { Drawer, DrawerFooter, Field, SelectField, controlInset, th, t } from "@/components/form-kit";
import { fmt, localToday } from "@/lib/format";

type Plan = {
  customer: { id: string; name: string }; deliveries: { id: string; no: string | null }[];
  lines: { serviceName: string; description: string; qty: number; rate: number; amount: number; minApplied: boolean; basisLabel: string; uom?: string | null }[];
  total: number; taxes: { label: string; amount: number }[]; grandTotal: number; unpriced: { goodsName: string }[]; skipped: { deliveryNo: string | null; goodsName: string; reason: string }[]; alreadyInvoiced: number; problems: string[];
  terms: { termsDays: number | null }; customerRef?: string | null;
};

export function InvoiceDeliveriesDrawer({ deliveryIds, onClose, onDone }: { deliveryIds: string[]; onClose: () => void; onDone: (message: string) => void }) {
  const [plan, setPlan] = useState<Plan | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [date, setDate] = useState(localToday());
  const [dueDate, setDueDate] = useState("");
  const [reference, setReference] = useState("");
  const [tax, setTax] = useState("");   // "" = as set on each service
  const [rates, setRates] = useState<{ id: string; name: string; rate: number | string | null; status?: string | null }[]>([]);
  const [codes, setCodes] = useState<{ id: string; name: string }[]>([]);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/accounting/tax-rates").then(r => (r.ok ? r.json() : [])).then(d => { if (Array.isArray(d)) setRates(d.filter(x => x.status !== "Inactive")); }).catch(() => {});   // the services' own tax still applies
    fetch("/api/accounting/tax-codes").then(r => (r.ok ? r.json() : null)).then(d => { if (d?.codes && !d.synced) setCodes(d.codes); }).catch(() => {});
  }, []);
  useEffect(() => {
    let live = true;
    fetch("/api/customer-stock/deliveries/invoice", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ deliveryIds, preview: true, tax, invoiceDate: date }) })
      .then(async r => { const d = await r.json().catch(() => null); if (!live) return; if (r.ok && d?.lines) { setErr(null); setPlan(d); setReference(x => x || (d.customerRef ?? "")); } else { setLoadErr(d?.error || "Could not prepare the invoice."); setErr(d?.error || "Could not work out the tax."); } })
      .catch(() => setLoadErr("Could not prepare the invoice."));
    return () => { live = false; };
  }, [deliveryIds.join(","), tax, date]);

  async function post() {
    setSaving(true); setErr(null);
    const r = await fetch("/api/customer-stock/deliveries/invoice", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ deliveryIds, invoiceDate: date, dueDate: dueDate || undefined, tax, reference: reference || undefined }) });
    const d = await r.json().catch(() => ({}));
    setSaving(false);
    if (!r.ok) { setErr(d?.error || "Could not create the invoice."); return; }
    onDone(`Invoice ${d.docNumber ?? ""} created · ${fmt.num2(d.total)} for ${(d.deliveries ?? []).filter(Boolean).join(", ")}`);
  }

  const blocked = !plan || plan.problems.length > 0;
  return (
    <Drawer title="Invoice the work done" size="2xl" onClose={onClose}
      subtitle={plan ? `${plan.customer.name} · ${plan.deliveries.map(d => d.no).filter(Boolean).join(", ")}` : undefined}
      footer={<DrawerFooter saving={saving} onClose={onClose} onSave={post} saveLabel={plan ? `Create invoice · ${fmt.num2(plan.grandTotal)}` : "Create invoice"} err={err} saveDisabled={blocked} />}>
      {!plan ? <p className="text-[13px] text-stone-500">{loadErr ?? "Preparing…"}</p> : (
        <div className="space-y-5">
          <p className={t.hint}>This bills the service, not the goods: the goods belong to the customer and nothing about them is posted. The invoice is an ordinary invoice and can be edited or deleted like any other.</p>
          {plan.problems.length > 0 && (
            <div className="rounded-lg border border-amber-700/60 px-3 py-2 text-[13px] text-amber-300 space-y-1">{plan.problems.map((p, i) => <div key={i}>{p}</div>)}</div>
          )}
          {plan.lines.length > 0 && (
            <div className="rounded-lg border border-stone-800 overflow-hidden">
              <table className="w-full text-[12px]">
                <thead><tr className="border-b border-stone-800"><th className={th}>Service</th><th className={th}>Charged on</th><th className={`${th} text-right`}>Quantity</th><th className={`${th} text-right`}>Rate</th><th className={`${th} text-right`}>Amount</th></tr></thead>
                <tbody>
                  {plan.lines.map((l, i) => (
                    <tr key={i} className="border-b border-stone-800/60 last:border-0">
                      <td className="px-2.5 py-1.5 text-stone-200">{l.description}</td>
                      <td className="px-2.5 py-1.5 text-stone-400">{l.minApplied ? "Minimum charge" : l.basisLabel}</td>
                      <td className="px-2.5 py-1.5 text-right tabular-nums text-stone-300">{fmt.qty(l.qty)} {l.uom ?? ""}</td>
                      <td className="px-2.5 py-1.5 text-right tabular-nums text-stone-300">{fmt.num2(l.rate)}</td>
                      <td className="px-2.5 py-1.5 text-right tabular-nums text-stone-100">{fmt.num2(l.amount)}</td>
                    </tr>
                  ))}
                  {[{ label: "Before tax", amount: plan.total }, ...(plan.taxes.length ? plan.taxes : [{ label: "No tax on this invoice", amount: 0 }])].map((x, i) => (
                    <tr key={i}><td colSpan={4} className="px-2.5 py-1.5 text-right text-stone-400">{x.label}</td><td className="px-2.5 py-1.5 text-right tabular-nums text-stone-200">{fmt.num2(x.amount)}</td></tr>
                  ))}
                  <tr className="border-t border-stone-800"><td colSpan={4} className="px-2.5 py-1.5 text-right text-stone-300">Invoice total</td><td className="px-2.5 py-1.5 text-right tabular-nums font-semibold text-stone-100">{fmt.num2(plan.grandTotal)}</td></tr>
                </tbody>
              </table>
            </div>
          )}
          {plan.skipped.length > 0 && <p className={t.secondary}>Left off: {plan.skipped.map(s => `${s.goodsName} on ${s.deliveryNo ?? "a delivery"} (${s.reason.toLowerCase()})`).join("; ")}.</p>}
          {plan.alreadyInvoiced > 0 && <p className={t.secondary}>{plan.alreadyInvoiced} line{plan.alreadyInvoiced === 1 ? "" : "s"} of these deliveries are already invoiced and are not billed again.</p>}
          <div className="grid grid-cols-2 gap-4">
            <Field label="Tax" hint="From Accounting, Setup, Tax Rates and Tax Codes. The invoice can be edited after it is created.">
              <SelectField inset value={tax} onChange={e => setTax(e.target.value)}>
                <option value="">As set on each service</option><option value="none">No tax</option>
                {codes.length > 0 && <optgroup label="Tax codes">{codes.map(c => <option key={c.id} value={`code:${c.id}`}>{c.name}</option>)}</optgroup>}
                {rates.length > 0 && <optgroup label="Tax rates">{rates.map(r => <option key={r.id} value={`rate:${r.id}`}>{r.name}{r.rate != null ? ` (${Number(r.rate)}%)` : ""}</option>)}</optgroup>}
              </SelectField>
            </Field>
            <Field label="Invoice date" required><input type="date" className={controlInset} value={date} onChange={e => setDate(e.target.value)} /></Field>
            <Field label="Due date" hint={plan.terms.termsDays != null ? `Empty = ${plan.terms.termsDays} days from the invoice date.` : "Empty = the customer's terms."}><input type="date" className={controlInset} value={dueDate} onChange={e => setDueDate(e.target.value)} /></Field>
            <Field label="Reference" hint="The customer's PO or job number."><input className={controlInset} value={reference} maxLength={64} onChange={e => setReference(e.target.value)} /></Field>
          </div>
        </div>
      )}
    </Drawer>
  );
}
