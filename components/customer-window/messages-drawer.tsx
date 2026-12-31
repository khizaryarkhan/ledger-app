"use client";

/** Our side of the conversation with a customer: one per order. Everything written here is read by the customer. */

import { useCallback, useEffect, useRef, useState } from "react";
import { Send } from "lucide-react";
import { Button } from "@/components/ui";
import { Drawer, Field, SelectField, controlInset, t } from "@/components/form-kit";
import { TellCustomer, mailNote } from "@/components/customer-window/tell-customer";
import { inThread, MESSAGE_MAX, saidAt } from "@/lib/dyeing/customer-messages";
import type { Conversation } from "@/lib/dyeing/customer-messages-server";

const REFRESH_MS = 30_000;

export function MessagesDrawer({ partyId, orderId, onClose, onChanged }: { partyId: string; orderId?: string | null; onClose: () => void; onChanged?: () => void }) {
  const [c, setC] = useState<Conversation | null>(null);
  const [thread, setThread] = useState<string | null>(orderId ?? null);
  const [body, setBody] = useState("");
  const [mailTo, setMailTo] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [done, setDone] = useState("");
  const [mailFailed, setMailFailed] = useState(false);
  const list = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    const r = await fetch(`/api/customer-stock/windows/${partyId}/messages`).catch(() => null), d = await r?.json().catch(() => null);
    if (!r?.ok || !d?.messages) return setErr(d?.error || "Could not load the messages.");
    setC(d);
  }, [partyId]);
  useEffect(() => { load(); const timer = setInterval(load, REFRESH_MS); return () => clearInterval(timer); }, [load]);

  const mine = c ? inThread(c.messages, thread) : [], last = mine[mine.length - 1], waits = (id: string | null) => (c ? inThread(c.messages, id).filter(m => c.waiting.includes(m.id)).length : 0);
  useEffect(() => { list.current?.scrollTo({ top: list.current.scrollHeight }); }, [last?.id, thread]);

  async function post(more: object, message: string) {
    setBusy(true); setErr(""); setDone("");
    const r = await fetch(`/api/customer-stock/windows/${partyId}/messages`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ orderId: thread, upTo: last?.id, ...more }) }).catch(() => null);
    const d = await r?.json().catch(() => null);
    setBusy(false);
    if (!r?.ok) return setErr(d?.error || "That did not work. Try again.");
    if (!("done" in more)) setBody("");
    setMailFailed(!!d?.emailError); setDone(message + mailNote(d)); load(); onChanged?.();
  }
  const others = c?.orders.filter(o => o.live || inThread(c.messages, o.id).length > 0) ?? [];
  const label = (id: string | null, name: string) => `${name}${waits(id) ? ` (${waits(id)} to answer)` : ""}`;

  return (
    <Drawer title="Messages" size="lg" onClose={onClose} subtitle={c ? `With ${c.partyName}. They read everything written here.` : undefined}
      footer={
        <div className="flex items-center justify-end gap-3">
          <p aria-live="polite" className={`mr-auto min-w-0 text-[12px] ${err || mailFailed ? "text-rose-400" : "text-emerald-400"}`}>{c && (err || done)}</p>
          <Button variant="ghost" onClick={onClose}>Close window</Button>
          {waits(thread) > 0 && <Button variant="secondary" disabled={busy} onClick={() => post({ done: true }, "Marked as dealt with.")}>No answer needed</Button>}
          <Button icon={Send} disabled={busy || !c || !body.trim() || mailTo === ""} onClick={() => post({ body, email: mailTo }, "Sent to their page.")}>{busy ? "Sending…" : "Send"}</Button>
        </div>}>
      {!c ? <p className={err ? "text-[13px] text-rose-400" : t.secondary}>{err || "Loading…"}</p> : (
        <div className="space-y-4">
          <Field label="About"><SelectField inset value={thread ?? ""} onChange={e => { setThread(e.target.value || null); setDone(""); setErr(""); }}>
            <option value="">{label(null, "Not about one order")}</option>
            {others.map(o => <option key={o.id} value={o.id}>{label(o.id, `Order ${o.ref}`)}</option>)}
          </SelectField></Field>
          <div ref={list} role="log" aria-label="Messages" tabIndex={0} className="max-h-[45vh] min-h-[96px] overflow-y-auto rounded-lg border border-stone-800 bg-stone-950 p-3 space-y-3">
            {!mine.length && <p className={t.secondary}>Nothing written yet.</p>}
            {mine.map(m => (
              <div key={m.id} className={`max-w-[85%] w-fit rounded-lg border px-3 py-2 ${m.fromCustomer ? "border-stone-700 bg-stone-800" : "ml-auto border-sky-500/30 bg-sky-500/10"}`}>
                <p className="text-[12px] text-stone-400">{m.author} · {saidAt(m.at)}{m.aboutColour && <span className="text-stone-200"> · about the colour</span>}{c.waiting.includes(m.id) && <span className="text-amber-400"> · to answer</span>}</p>
                <p className="whitespace-pre-wrap break-words text-[13px] text-stone-100">{m.body}</p>
              </div>
            ))}
          </div>
          <Field label="Your message" hint="Signed with your name. The customer reads it, so no internal notes here."><textarea rows={3} maxLength={MESSAGE_MAX} className={`${controlInset} h-auto py-2`} value={body} onChange={e => setBody(e.target.value)} /></Field>
          <TellCustomer partyId={partyId} value={mailTo} onChange={setMailTo} label="Email it to them too" />
          {!c.live && mailTo === null && <p className="text-[13px] text-amber-400">Their private page is not open, so they will not see this until you share it.</p>}
        </div>
      )}
    </Drawer>
  );
}
