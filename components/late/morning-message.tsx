"use client";

/** "Send me this every morning": each person's own, to the address they sign in with. */

import { useState } from "react";
import { BellOff, BellRing } from "lucide-react";
import { Button } from "@/components/ui";
import { Drawer, DrawerFooter, Field, SelectField, t } from "@/components/form-kit";
import { MESSAGE_HOURS } from "@/lib/dyeing/morning";

type Message = { hour: number; timeZone: string } | null;
const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
const clock = (h: number) => `${h}:00`;

export function MorningMessage({ message, onChanged }: { message: Message; onChanged: (m: Message, text: string) => void }) {
  const [open, setOpen] = useState(false);
  const [hour, setHour] = useState(String(message?.hour ?? 7));
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  async function call(method: "PUT" | "DELETE") {
    setSaving(true); setErr(null);
    const r = await fetch("/api/production/late/message", { method, headers: { "Content-Type": "application/json" }, body: method === "PUT" ? JSON.stringify({ hour: Number(hour), timeZone: zone() }) : undefined }).catch(() => null);
    const d = await r?.json().catch(() => null);
    setSaving(false);
    if (!r?.ok) return setErr(d?.error || "Could not save this.");
    setOpen(false); onChanged(d.message, d.message ? `You will get it every morning at ${clock(d.message.hour)}.` : "The morning message is off.");
  }
  return (
    <>
      <Button variant="secondary" icon={message ? BellRing : BellOff} onClick={() => { setHour(String(message?.hour ?? 7)); setErr(null); setOpen(true); }}>{message ? `Every morning at ${clock(message.hour)}` : "Send me this every morning"}</Button>
      {open && (
        <Drawer title="Morning message" size="md" onClose={() => setOpen(false)} subtitle="A short email: which jobs will miss their date, why, and what would save them."
          footer={<DrawerFooter saving={saving} onClose={() => setOpen(false)} onSave={() => call("PUT")} saveLabel="Send it to me" err={err}
            extra={message ? <Button variant="ghost" disabled={saving} onClick={() => call("DELETE")}>Stop sending it</Button> : undefined} />}>
          <div className="space-y-4">
            <Field label="At" hint={`Your time (${(message?.timeZone && message.timeZone !== zone() ? `now ${message.timeZone}, will be ` : "") + zone()})`}>
              <SelectField inset value={hour} onChange={e => setHour(e.target.value)}>{MESSAGE_HOURS.map(h => <option key={h} value={h}>{clock(h)}</option>)}</SelectField>
            </Field>
            <p className={t.secondary}>It goes to the email you sign in with, every day there is an open job with a date. On a good day it says everything is on time.</p>
          </div>
        </Drawer>
      )}
    </>
  );
}
