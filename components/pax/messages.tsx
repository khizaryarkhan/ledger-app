"use client";

/** Reports by email and alerts: when to send one, the form the chat fills in, and the list of alerts. Always the signed-in person's own. */

import { useCallback, useEffect, useState } from "react";
import { BellRing, Check, Loader2, Mail } from "lucide-react";
import { Button } from "@/components/ui";
import { Drawer, DrawerFooter, Field, SelectField, controlInset } from "@/components/form-kit";
import { formatDateShort } from "@/lib/format";
import { ALERTS, ONLY_MEMBERS, SEND_HOURS, WEEKDAYS, sayWhen, type AlertKind, type When } from "@/lib/pax/messages";
import type { MessageOffer } from "@/lib/pax/dyeing/message-tool";

export type Schedule = When & { timeZone: string | null; lastSentOn: string | null; note: string | null };
type AlertRow = { kind: AlertKind; may: boolean; on: boolean; threshold: number | null; lastSentAt: string | null; note: string | null };
const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

async function call(url: string, method: string, body?: unknown): Promise<{ data?: any; error?: string }> {
  const r = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }).catch(() => null), d = await r?.json().catch(() => null);
  return r?.ok ? { data: d } : { error: d?.error || "Could not reach the server. Try again." };
}

/** Days of the week, or one day of the month, and the hour where the person is. */
function WhenPicker({ when, onChange }: { when: When; onChange: (w: When) => void }) {
  const monthly = !!when.monthDay, days = when.days ?? [];
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-3">
        <Field label="How often"><SelectField inset value={monthly ? "month" : "week"} onChange={e => onChange(e.target.value === "month" ? { monthDay: 1, hour: when.hour } : { days: [1], hour: when.hour })}><option value="week">On days of the week</option><option value="month">Once a month</option></SelectField></Field>
        <Field label="At" hint={`Your time, ${zone()}`}><SelectField inset value={String(when.hour)} onChange={e => onChange({ ...when, hour: Number(e.target.value) })}>{SEND_HOURS.map(h => <option key={h} value={h}>{h}:00</option>)}</SelectField></Field>
      </div>
      {monthly ? <Field label="Day of the month"><SelectField inset value={String(when.monthDay)} onChange={e => onChange({ ...when, monthDay: Number(e.target.value) })}>{Array.from({ length: 28 }, (_, i) => <option key={i} value={i + 1}>{i + 1}</option>)}</SelectField></Field>
        : <div role="group" aria-label="Days" className="flex flex-wrap gap-1.5">{WEEKDAYS.map((d, i) => { const on = days.includes(i + 1); return <button key={d} type="button" aria-pressed={on} aria-label={d} onClick={() => onChange({ ...when, days: on ? days.filter(x => x !== i + 1) : [...days, i + 1].sort() })} className={`h-8 w-11 rounded-md text-[12px] ring-1 ${on ? "bg-primary text-white ring-primary" : "bg-stone-950 text-stone-300 ring-stone-700 hover:ring-stone-500"}`}>{d.slice(0, 3)}</button>; })}</div>}
    </div>
  );
}
const ready = (w: When) => !!w.monthDay || !!w.days?.length;
const body = (w: When) => ({ ...(w.monthDay ? { monthDay: w.monthDay } : { days: w.days }), hour: w.hour, timeZone: zone() });

export function ScheduleDrawer({ report, onClose, onSaved }: { report: { id: string; title: string; dates: string | null; schedule: Schedule | null }; onClose: () => void; onSaved: () => void }) {
  const [when, setWhen] = useState<When>(report.schedule ? { days: report.schedule.days, monthDay: report.schedule.monthDay, hour: report.schedule.hour } : { days: [1], hour: 8 });
  const [saving, setSaving] = useState(false), [err, setErr] = useState<string | null>(null);
  async function go(on: boolean) {
    setSaving(true); setErr(null);
    const r = await call(`/api/pax-console/reports/${report.id}/schedule`, on ? "PUT" : "DELETE", on ? body(when) : undefined);
    setSaving(false);
    if (r.error) return setErr(r.error);
    onSaved();
  }
  return (
    <Drawer title="Email it to me" subtitle={report.title} size="md" onClose={onClose}
      footer={<DrawerFooter saving={saving} onClose={onClose} onSave={() => go(true)} saveLabel="Email it to me" saveDisabled={!ready(when)} err={err} extra={report.schedule ? <Button variant="ghost" disabled={saving} onClick={() => go(false)}>Stop sending it</Button> : undefined} />}>
      <div className="space-y-4">
        <WhenPicker when={when} onChange={setWhen} />
        {report.dates === "fixed" && <p className="text-[12px] text-amber-400">This report keeps its exact dates, so every email will be about the same days. Save it as “Always up to date” to have the dates move.</p>}
        <p className="text-[12px] text-stone-400">It goes to the email you sign in with, with the figures of that moment and what you may see then.</p>
      </div>
    </Drawer>
  );
}

/** What was said when an offer was taken up, kept while the conversation is open: the card is drawn again whenever its tab is. */
const taken = new WeakMap<MessageOffer, string>();

/** What the chat filled in. Nothing is set up until the button is pressed. */
export function OfferCard({ offer, onSaved }: { offer: MessageOffer; onSaved?: () => void }) {
  const [title, setTitle] = useState(offer.what === "report" ? offer.title : ""), [when, setWhen] = useState<When>(offer.what === "report" ? offer.when : { hour: 8 }), [limit, setLimit] = useState(offer.what === "alert" && offer.threshold != null ? String(offer.threshold) : "");
  const [busy, setBusy] = useState(false), [err, setErr] = useState(""), [done, setDone] = useState(taken.get(offer) ?? "");
  async function go() {
    setBusy(true); setErr("");
    const r = offer.what === "report"
      ? await call("/api/pax-console/reports", "POST", { title, definition: { v: 2, report: offer.report, dates: "rolling", on: offer.on }, schedule: body(when) })
      : await call("/api/pax-console/alerts", "PUT", { kind: offer.kind, ...(ALERTS[offer.kind].limit ? { threshold: Number(limit) } : {}), timeZone: zone() });
    setBusy(false);
    if (r.error) return setErr(r.error);
    const said = offer.what === "report" ? `${sayWhen(when)}, to the email you sign in with. Change or stop it under Saved reports.` : "It is on. Change or stop it under Alerts.";
    taken.set(offer, said); setDone(said);
    onSaved?.();
  }
  const info = offer.what === "alert" ? ALERTS[offer.kind] : null;
  return (
    <div className="self-stretch max-w-[68ch] space-y-3 rounded-lg border border-sky-500/30 bg-stone-900 p-3">
      <p className="inline-flex items-center gap-2 text-[11px] font-medium uppercase tracking-wider text-sky-400">{info ? <BellRing size={13} /> : <Mail size={13} />}{info ? "Alert" : "Report by email"}</p>
      {info ? <><p className="text-[15px] font-semibold text-white">{info.label}</p><p className="text-[13px] text-stone-300">{info.what}</p>{info.limit && !done && <Field label={info.limit.label}><input inputMode="decimal" aria-label={info.limit.label} className={`${controlInset} max-w-[120px]`} value={limit} onChange={e => setLimit(e.target.value)} /></Field>}</>
        : !done && <><Field label="Name"><input className={controlInset} maxLength={80} value={title} onChange={e => setTitle(e.target.value)} /></Field><WhenPicker when={when} onChange={setWhen} /></>}
      {done ? <p className="inline-flex items-center gap-2 text-[13px] text-emerald-400"><Check size={14} />{done}</p>
        : <button type="button" onClick={go} disabled={busy || (offer.what === "report" ? !title.trim() || !ready(when) : !!info?.limit && !(limit.trim() && Number.isFinite(Number(limit))))} className="inline-flex h-8 items-center gap-2 rounded-lg bg-primary px-3 text-[13px] font-medium text-white hover:bg-primary-hover disabled:opacity-50">{busy && <Loader2 size={13} className="animate-spin" />}{info ? "Tell me" : "Email it to me"}</button>}
      {err && <p role="alert" className="text-[12px] text-red-400">{err}</p>}
    </div>
  );
}

export function AlertsPanel() {
  const [got, setGot] = useState<{ email: string | null; alerts: AlertRow[] } | null>(null), [err, setErr] = useState(""), [busy, setBusy] = useState<string | null>(null), [typed, setTyped] = useState<Record<string, string>>({});
  const take = (r: { data?: any; error?: string }) => { if (r.error) setErr(r.error); else { setErr(""); setGot(r.data); setTyped({}); } };
  const load = useCallback(async () => take(await call("/api/pax-console/alerts", "GET")), []);
  useEffect(() => { load(); }, [load]);
  async function set(a: AlertRow, on: boolean) {
    const limit = ALERTS[a.kind].limit, t = typed[a.kind] ?? String(a.threshold ?? limit?.start ?? "");
    if (on && limit && !(t.trim() && Number.isFinite(Number(t)))) return setErr("Give a figure.");
    setBusy(a.kind); take(on ? await call("/api/pax-console/alerts", "PUT", { kind: a.kind, ...(limit ? { threshold: Number(t) } : {}), timeZone: zone() }) : await call(`/api/pax-console/alerts?kind=${a.kind}`, "DELETE")); setBusy(null);
  }
  return (
    <div className="flex-1 overflow-y-auto px-6 py-6">
      <div className="mx-auto max-w-3xl space-y-4">
        <div>
          <h2 className="text-[20px] font-semibold tracking-tight text-white">Alerts</h2>
          <p className="mt-1 text-[13px] text-stone-400">Be told by email{got?.email ? ` at ${got.email}` : ""} when something starts to go wrong. You are told once, not again while it lasts. Checked every hour from 6:00 to 21:00, your time.</p>
        </div>
        {err && <p role="alert" className="text-[13px] text-red-400">{err}</p>}
        {!got ? !err && <Loader2 size={14} className="animate-spin text-stone-500" /> : !got.alerts.length && <p className="text-[13px] text-stone-400">{got.email ? "None of the alerts are part of your access." : ONLY_MEMBERS}</p>}
        <ul className="space-y-2">
          {got?.alerts.map(a => { const info = ALERTS[a.kind], was = String(a.threshold ?? info.limit?.start ?? ""), t = typed[a.kind] ?? was; return (
            <li key={a.kind} className={`flex flex-wrap items-center gap-3 rounded-lg border px-4 py-3 ${a.on ? "border-sky-500/40 bg-sky-500/5" : "border-stone-800 bg-stone-900/50"}`}>
              <div className="min-w-0 flex-1 basis-72">
                <p className="text-[13px] font-medium text-stone-100">{info.label}</p>
                <p className="text-[12px] text-stone-400">{info.what}</p>
                {a.on && a.lastSentAt && <p className="text-[12px] text-stone-500">Last told you on {formatDateShort(new Date(a.lastSentAt))}</p>}
                {a.note ? <p className="text-[12px] text-amber-400">{a.note}</p> : !a.may && <p className="text-[12px] text-amber-400">The figures behind this are not part of your access now, so nothing is sent.</p>}
              </div>
              {a.may && info.limit && <label className="flex items-center gap-2 text-[12px] text-stone-400">{info.limit.label}<input inputMode="decimal" className={`${controlInset} !h-8 !w-16 text-right`} value={t} onChange={e => setTyped(x => ({ ...x, [a.kind]: e.target.value }))} /></label>}
              {a.may && a.on && t !== was && <Button disabled={!!busy} onClick={() => set(a, true)}>Save</Button>}
              <Button variant={a.on ? "secondary" : "primary"} disabled={!!busy} onClick={() => set(a, !a.on)}>{busy === a.kind ? "Saving…" : a.on ? "Turn off" : "Turn on"}</Button>
            </li>
          ); })}
        </ul>
      </div>
    </div>
  );
}
