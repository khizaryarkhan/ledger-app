"use client";

/** The dyed piece goes to the customer and an email asks them to approve it on their own page. Without an email it is only marked as sent. */

import { useEffect, useState } from "react";
import { AlertTriangle, Printer } from "lucide-react";
import { Drawer, DrawerFooter, Field, Section, controlInset, controlMultiline } from "@/components/form-kit";
import { linkButton } from "@/components/samples/detail-parts";
import { mailNote } from "@/components/customer-window/tell-customer";
import { DIP_BUTTON, MAIL_SUBJECT_MAX, MAIL_TEXT_MAX, dipMail } from "@/lib/dyeing/customer-window";
import { dipName } from "@/lib/dyeing/lab-dips";
import { formatDateShort, localToday } from "@/lib/format";
import type { DipRow } from "@/lib/dyeing/lab-dips-server";
import type { SampleRow } from "@/lib/dyeing/samples-server";

type Mail = { email: string; canEmail: boolean; window: { live: boolean } | null };

export function SendDrawer({ sample, dips, again, onClose, onDone }: { sample: SampleRow; /** Those going now, or those already with the customer. */ dips: DipRow[]; /** They were sent before: only the email goes again. */ again?: boolean; onClose: () => void; onDone: (message: string) => void }) {
  const [mail, setMail] = useState<Mail | null>(null);
  const [loading, setLoading] = useState(true);
  const [by, setBy] = useState<"email" | "none">(again ? "email" : "none");
  const [f, setF] = useState(() => ({ sentDate: localToday(), to: "", ...dipMail(sample.colour, sample.customerRef, dips.map(d => dipName(d)), !!again) }));
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const set = (p: Partial<typeof f>) => { setErr(null); setF(x => ({ ...x, ...p })); };
  useEffect(() => {
    let here = true;
    fetch(`/api/customer-stock/windows?partyId=${sample.partyId}&mail=1`).then(r => (r.ok ? r.json() : null)).catch(() => null).then((d: (Mail & { partyId?: string }) | null) => {
      if (!here) return;
      setLoading(false);
      if (!d?.partyId) return;
      setMail(d); setF(x => ({ ...x, to: x.to || d.email }));
      if (d.canEmail) setBy("email");   // the email is the usual way; only a dye house with no mailbox starts without
    });
    return () => { here = false; };
  }, [sample.partyId]);

  const canEmail = !!mail?.canEmail, emailing = by === "email" && canEmail;
  async function send() {
    if (emailing && !f.to.trim()) return setErr("Type the customer's email address.");
    if (emailing && !f.message.trim()) return setErr("Write a message, or send without an email.");
    setSaving(true); setErr(null);
    const res = await fetch(`/api/customer-stock/samples/${sample.id}/dips`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ again: !!again, sentDate: f.sentDate, ...(emailing ? { email: f.to, subject: f.subject, message: f.message } : {}) }) }).catch(() => null);
    const d = await res?.json().catch(() => null);
    setSaving(false);
    if (!res?.ok) return setErr(d?.error || "That did not work. Nothing was sent.");
    onDone(again ? `${sample.sampleNo}: the customer was emailed again.` : `${sample.sampleNo}: lab dip marked as sent.${mailNote(d)}`);
  }

  const tile = (on: boolean) => `flex-1 rounded-lg border px-3 py-2.5 text-left text-[13px] disabled:opacity-50 ${on ? "border-emerald-500 ring-1 ring-emerald-500 text-stone-100" : "border-stone-700 text-stone-300 hover:border-stone-500"}`;
  return (
    <Drawer title={again ? "Email the customer again" : "Send the lab dip"} size="xl" onClose={onClose} subtitle={`${sample.sampleNo} · ${sample.colour} · to ${sample.partyName}`}
      footer={<DrawerFooter saving={saving} onClose={onClose} onSave={send} saveLabel={again ? "Send email" : emailing ? "Send and email" : "Mark as sent"} saveDisabled={loading || (again && !canEmail)} err={err} />}>
      <div className="space-y-7">
        <Section title={again ? "With the customer" : "1. The dyed piece"} desc={again ? undefined : "They approve the colour on the piece itself, so it still has to reach them."}>
          <div className="flex flex-wrap items-end justify-between gap-3">
            <ul className="space-y-1 text-[13px] text-stone-100">{dips.map(d => <li key={d.id}>{dipName(d)}{d.sentDate && <span className="text-stone-400"> · sent {formatDateShort(d.sentDate)}</span>}</li>)}</ul>
            {!again && <div className="flex flex-wrap items-end gap-3">
              <Field label="Leaves on"><input type="date" max={localToday()} className={`${controlInset} !w-40`} value={f.sentDate} onChange={e => set({ sentDate: e.target.value })} /></Field>
              <a href={`/print/sample-tag/${sample.id}`} target="_blank" rel="noopener noreferrer" className={`${linkButton} mb-1`}><Printer size={13} /> Print tag</a>
            </div>}
          </div>
        </Section>

        <Section title={again ? "The email" : "2. Tell the customer"}>
          {!loading && !canEmail && <p role="status" className="flex items-start gap-2 rounded-lg border border-stone-700 p-3 text-[13px] text-stone-200"><AlertTriangle size={15} aria-hidden className="mt-0.5 shrink-0 text-amber-400" />
            <span>{mail ? <>No mailbox is connected, so nothing can be emailed from here yet. An admin connects one under <a className="text-sky-400 hover:underline" href="/settings/email">Settings, Email</a>.</> : "The customer's email settings could not be read, so nothing can be emailed now."}</span></p>}
          {!again && canEmail && <div className="flex flex-col gap-3 sm:flex-row" role="radiogroup" aria-label="Tell the customer">
            <button type="button" role="radio" aria-checked={by === "email"} className={tile(by === "email")} onClick={() => { setErr(null); setBy("email"); }}><span className="block font-semibold">Email them</span><span className="text-[12px] text-stone-400">Asks them to approve it on their page</span></button>
            <button type="button" role="radio" aria-checked={by === "none"} className={tile(by === "none")} onClick={() => { setErr(null); setBy("none"); }}><span className="block font-semibold">No email</span><span className="text-[12px] text-stone-400">Only mark it as sent</span></button>
          </div>}
          {emailing && (
            <div className="space-y-3">
              <Field label="To" required hint="More than one: put a comma between them"><input className={controlInset} value={f.to} onChange={e => set({ to: e.target.value })} placeholder="name@company.com" /></Field>
              <Field label="Subject"><input className={controlInset} maxLength={MAIL_SUBJECT_MAX} value={f.subject} onChange={e => set({ subject: e.target.value })} /></Field>
              <Field label="Message"><textarea className={`${controlMultiline} !min-h-[150px]`} maxLength={MAIL_TEXT_MAX} value={f.message} onChange={e => set({ message: e.target.value })} /></Field>
              <p className="text-[12px] text-stone-400">The email begins with &quot;Hello {sample.partyName}&quot; and ends with a button, <b className="text-stone-200">{DIP_BUTTON}</b>. It opens {sample.partyName}&apos;s main page, with everything that waits for them, by the same link in every email. Their answer comes back to this sample.</p>
              {!mail?.window?.live && <p className="text-[12px] text-amber-400">This also opens their private page, where they see all their orders with you.</p>}
            </div>
          )}
        </Section>
      </div>
    </Drawer>
  );
}
