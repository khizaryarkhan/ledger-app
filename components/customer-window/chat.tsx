"use client";

/** One conversation on the customer's own page: about one order, or about anything else. */

import { useEffect, useRef, useState } from "react";
import { inThread, MESSAGE_MAX, NAME_MAX, saidAt, type ChatMessage } from "@/lib/dyeing/customer-messages";

const NAME = "customer-window-name";
const store = { get: (k: string) => { try { return localStorage.getItem(k) ?? ""; } catch { return ""; } }, set: (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* a private window remembers nothing */ } } };

export function Chat({ token, orderId, title, button, hint, waiting, all, onSent }: { token: string; orderId: string | null; title: string; /** Shown as a button of its own, not as a line in an order. */ button?: boolean; hint?: string; waiting: boolean; all: ChatMessage[]; onSent: () => Promise<void> }) {
  const mine = inThread(all, orderId), last = mine[mine.length - 1], seenKey = `customer-window-seen-${orderId ?? "other"}`;
  const [open, setOpen] = useState(false);
  const [seen, setSeen] = useState("");
  const [body, setBody] = useState("");
  const [name, setName] = useState("");
  const [colour, setColour] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const list = useRef<HTMLDivElement>(null);

  useEffect(() => { setSeen(store.get(seenKey)); setName(store.get(NAME)); }, [seenKey]);
  useEffect(() => {
    if (!open) return;
    if (last) { store.set(seenKey, last.id); setSeen(last.id); }
    list.current?.scrollTo({ top: list.current.scrollHeight });
  }, [open, last?.id]);   // eslint-disable-line react-hooks/exhaustive-deps
  const fresh = !!last && !last.fromCustomer && last.id !== seen;

  async function send(e: React.FormEvent) {
    e.preventDefault();
    if (!body.trim() || !name.trim()) return setErr(body.trim() ? "Please give your name." : "Write your message.");
    setBusy(true); setErr("");
    try {
      const r = await fetch(`/api/customer-window/${token}/messages`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ orderId, body, saidBy: name, aboutColour: colour }) });
      const d = await r.json().catch(() => null);
      if (!r.ok) return setErr(d?.error || "Your message was not sent. Try again.");
      store.set(NAME, name.trim()); setBody(""); setColour(false);
      await onSent();
    } catch { setErr("Your message was not sent. Check your connection and try again."); } finally { setBusy(false); }
  }

  return (
    <details className={button ? "cw-chat as-button" : "cw-chat"} open={open} onToggle={e => setOpen(e.currentTarget.open)}>
      <summary>{title}{mine.length > 0 && ` (${mine.length})`}{fresh && <span className="cw-count">New</span>}</summary>
      {mine.length > 0 && <div ref={list} className="cw-talk" role="log" aria-label={title} tabIndex={0}>
        {mine.map(m => <div key={m.id} className={m.fromCustomer ? "cw-msg me" : "cw-msg"}><p className="cw-sub">{m.author} · {saidAt(m.at)}</p><p className="cw-text">{m.body}</p></div>)}
      </div>}
      <form onSubmit={send}>
        {hint && <p className="cw-sub" style={{ marginTop: 10 }}>{hint}</p>}
        <label>Your message<textarea rows={3} maxLength={MESSAGE_MAX} value={body} onChange={e => setBody(e.target.value)} /></label>
        <label>Your name<input value={name} maxLength={NAME_MAX} autoComplete="name" onChange={e => setName(e.target.value)} /></label>
        <label className="cw-tick"><input type="checkbox" checked={colour} onChange={e => setColour(e.target.checked)} /> This is about the colour</label>
        {err && <p role="alert" className="cw-err">{err}</p>}
        <div className="cw-btns"><button type="submit" className="cw-btn go" disabled={busy}>{busy ? "Sending…" : "Send"}</button></div>
        {(waiting || colour) && <p className="cw-sub" style={{ marginTop: 8 }}>A message does not approve a colour. Use the Approve button at the top of the page for that.</p>}
      </form>
    </details>
  );
}
