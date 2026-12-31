"use client";

/** One colour approval: what it covers, the lab dip and formula behind it. More fabrics can be put under it, and an admin can withdraw it. */

import { useEffect, useState, type ReactNode } from "react";
import { Button } from "@/components/ui";
import { Drawer, Field, Section, SelectField, controlInset, t } from "@/components/form-kit";
import { freedText } from "@/components/samples/answer-drawer";
import { askConfirm } from "@/lib/dialogs";
import { formatDateShort, localToday } from "@/lib/format";
import type { ApprovalRow } from "@/lib/dyeing/lab-dips-server";

type Named = { id: string; name: string; status?: string };

export function ApprovalDrawer({ approval: a, canWithdraw, onClose, onDone }: { approval: ApprovalRow; canWithdraw: boolean; onClose: () => void; onDone: (message: string) => void }) {
  const [fabrics, setFabrics] = useState<Named[]>([]);
  const [add, setAdd] = useState("");
  const [withdrawing, setWithdrawing] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const live = !a.withdrawnOn;
  useEffect(() => {
    if (live) fetch("/api/inventory/items?customerMaterial=only").then(r => (r.ok ? r.json() : Promise.reject())).then((d: Named[]) => setFabrics(d.filter(i => i.status !== "Inactive"))).catch(() => setErr("Could not load fabrics."));
  }, [live]);

  async function patch(body: object, message: (d: any) => string) {
    setBusy(true); setErr("");
    const res = await fetch(`/api/customer-stock/colour-approvals/${a.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...body, today: localToday() }) }).catch(() => null);
    const d = await res?.json().catch(() => null);
    setBusy(false);
    if (!res?.ok) return setErr(d?.error || "Could not change the approval.");
    onDone(message(d));
  }

  return (
    <Drawer title={a.approvalNo} size="lg" onClose={onClose} subtitle={`${a.shade} for ${a.partyName}`}
      footer={<div className="flex items-center justify-end gap-3">{err && <p role="alert" className="mr-auto text-[12px] text-rose-400">{err}</p>}
        {live && canWithdraw && !withdrawing && <Button variant="ghost" onClick={() => setWithdrawing(true)}>Withdraw</Button>}<Button variant="secondary" onClick={onClose}>Close window</Button></div>}>
      <div className="space-y-6">
        {!live && <p className="rounded-lg border border-stone-800 px-3 py-2 text-[13px] text-amber-400">Withdrawn on {formatDateShort(a.withdrawnOn!)}: {a.withdrawnReason}</p>}
        <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-[13px]">
          <Fact label="Colour">{a.shade}{a.colourRef && <span className="block text-stone-400">{a.colourRef}</span>}</Fact>
          <Fact label="Approved on">{formatDateShort(a.approvedOn)}{a.saidBy && <span className="block text-stone-400">by {a.saidBy}</span>}</Fact>
          <Fact label="Fabric">{a.fabric}</Fact>
          <Fact label="Formula"><a className="text-sky-400 hover:underline" href={`/supply-chain/formulas?open=${a.formulaId}`}>{a.formula}</a></Fact>
          <Fact label="Lab dip">{a.sampleId ? <a className="text-sky-400 hover:underline" href={`/supply-chain/samples?open=${a.sampleId}`}>{a.dip}</a> : "—"}</Fact>
          <Fact label="Swatch kept in">{a.swatchPlace ?? "—"}</Fact>
        </dl>
        <Section title="Also good for">
          <p className="text-[13px] text-stone-300">{a.covers.length ? a.covers.map(c => c.name).join(", ") : "No other fabric."}</p>
          {live && (
            <div className="flex items-end gap-2 mt-3">
              <Field label="Add a fabric" className="flex-1"><SelectField inset value={add} onChange={e => setAdd(e.target.value)}><option value="">Choose…</option>
                {fabrics.filter(i => i.id !== a.itemId && !a.covers.some(c => c.id === i.id)).map(i => <option key={i.id} value={i.id}>{i.name}</option>)}</SelectField></Field>
              <Button disabled={!add || busy} onClick={() => patch({ covers: [add] }, d => `${a.approvalNo} now covers ${d.fabrics.join(", ")}.${freedText(d)}`)}>Add</Button>
            </div>
          )}
        </Section>
        {live && (
          <Section title="Approval card" desc="A card with a QR code to keep with the swatch, or send to the customer. Scanning it when the bulk fabric arrives fills in the receipt. It never shows the formula.">
            <div className="flex items-center gap-4">
              <a href={`/print/approval-card/${a.id}`} target="_blank" rel="noopener noreferrer" className="rounded-md bg-stone-800 px-3 py-1.5 text-[13px] text-stone-100 ring-1 ring-stone-700 hover:bg-stone-700">Print or download the card</a>
              {canWithdraw && <button type="button" disabled={busy} className="text-[12px] text-sky-400 hover:underline" onClick={async () => { if (await askConfirm(`Replace the card of ${a.approvalNo}? Every card printed before will stop working.`)) patch({ newCard: true }, () => `${a.approvalNo} has a new card. Print it again.`); }}>Card lost? Replace it</button>}
            </div>
          </Section>
        )}
        {withdrawing && (
          <Section title="Withdraw this approval" desc="New work will need a new approval. Orders and dye lots already marked approved stay as they are; change those yourself if they must wait.">
            <div className="flex items-end gap-2">
              <Field label="Why" required className="flex-1"><input autoFocus className={controlInset} value={reason} onChange={e => setReason(e.target.value)} /></Field>
              <Button variant="danger" disabled={busy || !reason.trim()} onClick={() => patch({ withdraw: true, reason }, () => `${a.approvalNo} withdrawn.`)}>Withdraw it</Button>
            </div>
          </Section>
        )}
        <p className={t.secondary}>Judge the colour on the swatch, never on a screen.</p>
      </div>
    </Drawer>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return <div><dt className="text-[12px] text-stone-400">{label}</dt><dd className="text-stone-100">{children}</dd></div>;
}
