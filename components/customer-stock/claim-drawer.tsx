"use client";

/**
 * One loss claim: the loss it is for, the amount agreed with the customer, and what became of it. Agree an amount, waive it (the customer
 * accepts the loss) or withdraw it. An agreed claim can be credited: the preview shows exactly the credit note that would be posted, and
 * issuing it makes an ordinary credit note. Once credited the claim is frozen; delete the credit note to change it.
 */

import { useEffect, useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui";
import { Drawer, Field, Section, SelectField, controlInset, t } from "@/components/form-kit";
import { fmt, formatDate, localToday } from "@/lib/format";
import { itemCanBeSold, kindOf } from "@/lib/inventory/item-kinds";

export type Claim = {
  id: string; claimNo: string | null; partyName: string | null; lotNo: string | null; sourceLotNo: string | null; itemName: string | null; uom: string | null;
  loadedQty: number; lostQty: number; tolerancePct: number; abnormalQty: number; amount: number | null; storedStatus: string; status: string; note: string | null;
  createdAt: string; creditEntryId: string | null; nowAbnormalQty: number | null; drift: "same" | "more" | "less" | "none";
};
type Plan = { line: { description: string; amount: number } | null; total: number; problems: string[]; service: { name: string } | null };
const TONE: Record<string, string> = { Open: "text-stone-300", Agreed: "text-sky-400", Waived: "text-stone-500", Withdrawn: "text-stone-600", Credited: "text-emerald-400" };

export function ClaimDrawer({ claim, onClose, onChanged }: { claim: Claim; onClose: () => void; onChanged: (message: string) => void }) {
  const [amount, setAmount] = useState(claim.amount == null ? "" : String(claim.amount));
  const [note, setNote] = useState(claim.note ?? "");
  const [services, setServices] = useState<{ id: string; name: string }[]>([]);
  const [serviceId, setServiceId] = useState("");
  const [date, setDate] = useState(localToday());
  const [plan, setPlan] = useState<Plan | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    fetch("/api/inventory/items").then(r => r.json()).then(d => {
      const items: any[] = Array.isArray(d) ? d.filter((i: any) => i.status !== "Inactive") : [];
      setServices(items.filter(i => !kindOf(i.productType).tracked && itemCanBeSold(i) && i.incomeAccountId).map(i => ({ id: i.id, name: i.name })));
    }).catch(() => {});
  }, []);
  // The preview is the server's own plan; it is refreshed whenever the service changes or the claim does.
  useEffect(() => {
    setPlan(null);
    if (claim.storedStatus !== "Agreed" || claim.status === "Credited" || !serviceId) return;
    fetch(`/api/customer-stock/claims/${claim.id}/credit`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ serviceItemId: serviceId, preview: true }) })
      .then(r => r.json()).then(d => setPlan(d?.problems ? d : null)).catch(() => setPlan(null));
  }, [serviceId, claim.id, claim.storedStatus, claim.status]);

  async function call(url: string, method: string, body: unknown, done: string) {
    setErr(null); setBusy(true);
    const r = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const d = await r.json().catch(() => ({}));
    setBusy(false);
    if (!r.ok) { setErr(d?.error || "That did not work."); return; }
    onChanged(typeof d?.docNumber === "string" ? `${done} ${d.docNumber}` : done);
  }
  const setStatus = (status: string, label: string) => call(`/api/customer-stock/claims/${claim.id}`, "PATCH", { status, amount: amount === "" ? undefined : Number(amount), note }, `${claim.claimNo} ${label}`);
  const credit = () => call(`/api/customer-stock/claims/${claim.id}/credit`, "POST", { serviceItemId: serviceId, creditDate: date }, `Credit note created for ${claim.claimNo}:`);
  const unit = claim.uom ?? "";

  return (
    <Drawer title={`${claim.claimNo ?? "Claim"} · ${claim.partyName ?? ""}`} size="2xl" onClose={onClose}
      subtitle={<span className={TONE[claim.status]}>{claim.status}</span>}
      footer={<div className="flex items-center justify-between gap-3 px-5 py-3"><span className="text-[12px] text-rose-400">{err}</span><Button variant="ghost" onClick={onClose}>Close</Button></div>}>
      <div className="space-y-6">
        <Section title="The loss">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-[13px]">
            <Fact label="Lot" value={<>{claim.sourceLotNo ?? "—"}<div className="text-stone-500 text-[11px]">{claim.lotNo}</div></>} />
            <Fact label="Item" value={claim.itemName ?? "—"} />
            <Fact label="Loaded" value={`${fmt.qty(claim.loadedQty)} ${unit}`} />
            <Fact label="Lost" value={`${fmt.qty(claim.lostQty)} ${unit} · ${fmt.qty(claim.loadedQty ? (claim.lostQty / claim.loadedQty) * 100 : 0)} %`} />
            <Fact label="Tolerance" value={`${fmt.qty(claim.tolerancePct)} %`} />
            <Fact label="Above tolerance" value={<b className="text-amber-400">{fmt.qty(claim.abnormalQty)} {unit}</b>} />
            <Fact label="Raised" value={formatDate(String(claim.createdAt).slice(0, 10))} />
            {claim.drift === "more" || claim.drift === "less" ? <Fact label="Since then" value={<span className="text-amber-400">now {fmt.qty(claim.nowAbnormalQty ?? 0)} {unit} ({claim.drift === "more" ? "more loss" : "less loss"})</span>} /> : null}
          </div>
          {claim.drift === "more" || claim.drift === "less" ? <p className={t.hint}>More batches have finished on this lot since the claim was raised. The claim keeps the figures it was raised with.</p> : null}
        </Section>

        {claim.status === "Credited" ? (
          <Section title="Credit note">
            <p className="text-[13px] text-stone-300">A credit note for {fmt.num2(claim.amount ?? 0)} was issued. {claim.creditEntryId && <Link className="text-sky-400 hover:underline" href={`/accounting/transactions/${claim.creditEntryId}`}>Open it</Link>}</p>
            <p className={t.hint}>To change this claim, delete the credit note first; the claim then goes back to Agreed.</p>
          </Section>
        ) : claim.status === "Withdrawn" ? (
          <Section title="Withdrawn"><p className={t.secondary}>This claim was withdrawn. The lot can be claimed again from Raise a claim.</p></Section>
        ) : (
          <>
            <Section title="Agreement" desc="The amount agreed with the customer for the loss above tolerance. Nothing is posted until you issue the credit note.">
              <div className="grid grid-cols-2 gap-4">
                <Field label="Agreed amount"><input inputMode="decimal" className={controlInset} value={amount} onChange={e => setAmount(e.target.value)} /></Field>
                <Field label="Note"><input className={controlInset} value={note} maxLength={255} onChange={e => setNote(e.target.value)} /></Field>
              </div>
              <div className="flex flex-wrap gap-2 pt-1">
                {claim.storedStatus !== "Agreed" && <Button disabled={busy || amount === ""} onClick={() => setStatus("Agreed", "agreed")}>Mark agreed</Button>}
                {claim.storedStatus === "Agreed" && <Button variant="ghost" disabled={busy || amount === ""} onClick={() => setStatus("Agreed", "updated")}>Save amount</Button>}
                {claim.storedStatus !== "Waived" && <Button variant="ghost" disabled={busy} onClick={() => setStatus("Waived", "waived")}>Waive (customer accepts the loss)</Button>}
                {claim.storedStatus !== "Open" && <Button variant="ghost" disabled={busy} onClick={() => setStatus("Open", "reopened")}>Reopen</Button>}
                <Button variant="ghost" disabled={busy} onClick={() => setStatus("Withdrawn", "withdrawn")}>Withdraw</Button>
              </div>
            </Section>

            {claim.storedStatus === "Agreed" && (
              <Section title="Credit note" desc="Credits the customer for the agreed amount as an ordinary credit note against a service item. It moves no stock.">
                <div className="grid grid-cols-2 gap-4">
                  <Field label="Booked against" required hint="A service or other non-stock item with an income account; the credit reduces that account.">
                    <SelectField inset value={serviceId} onChange={e => setServiceId(e.target.value)}><option value="">{services.length ? "Choose…" : "No service item available"}</option>{services.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</SelectField>
                  </Field>
                  <Field label="Credit note date" required><input type="date" className={controlInset} value={date} onChange={e => setDate(e.target.value)} /></Field>
                </div>
                {plan && (
                  <div className="rounded-lg border border-stone-800 px-3 py-2 text-[13px] space-y-1">
                    {plan.problems.length > 0
                      ? plan.problems.map((p, i) => <div key={i} className="text-amber-300">{p}</div>)
                      : <div className="text-stone-300">{plan.line?.description} · <b>{fmt.num2(plan.total)}</b> (before tax)</div>}
                  </div>
                )}
                <div className="pt-1"><Button disabled={busy || !plan || plan.problems.length > 0} onClick={credit}>Issue credit note{plan?.total ? ` · ${fmt.num2(plan.total)}` : ""}</Button></div>
              </Section>
            )}
          </>
        )}
      </div>
    </Drawer>
  );
}

function Fact({ label, value }: { label: string; value: React.ReactNode }) {
  return <div><div className="text-[11px] uppercase tracking-wide text-stone-500">{label}</div><div className="text-stone-200 tabular-nums">{value}</div></div>;
}
