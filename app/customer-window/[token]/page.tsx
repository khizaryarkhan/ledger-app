"use client";

/**
 * Customer window: the page a dyeing customer opens from their private link. Public; the address is the key.
 * Its colours are its own, not the app's theme: it is read by people outside the app, mostly on a phone.
 */

import { useCallback, useEffect, useState } from "react";
import { useParams } from "next/navigation";
import { shadeTone } from "@/components/shade-name";
import { AnswerCard } from "@/components/customer-window/answer-card";
import { Chat } from "@/components/customer-window/chat";
import { windowCss } from "@/components/customer-window/style";
import { fmt, formatDateShort, localToday } from "@/lib/format";
import { expected, stepText, WINDOW_STEPS, type DipState, type WindowStep } from "@/lib/dyeing/customer-window";
import type { ChatMessage } from "@/lib/dyeing/customer-messages";
import type { WindowView } from "@/lib/dyeing/customer-window-server";

type Order = WindowView["orders"][number];
type Talk = { token: string; all: ChatMessage[]; onSent: () => Promise<void> };
const MESSAGES_EVERY_MS = 30_000;

export default function CustomerWindowPage() {
  const { token } = useParams<{ token: string }>();
  const [view, setView] = useState<WindowView | null>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setBusy(true);
    try {
      const r = await fetch(`/api/customer-window/${token}`), d = await r.json().catch(() => null);
      if (r.ok && d?.orders) { setView(d); setErr(""); } else setErr(d?.error || "Could not load this page.");
    } catch { setErr("Could not load this page. Check your connection."); } finally { setBusy(false); }
  }, [token]);
  useEffect(() => { load(); }, [load]);

  // Messages come by themselves while the page is in front of somebody. A failure keeps what is shown and tries again.
  const [all, setAll] = useState<ChatMessage[]>([]);
  const loadMessages = useCallback(async () => {
    const r = await fetch(`/api/customer-window/${token}/messages`).catch(() => null), d = r?.ok ? await r.json().catch(() => null) : null;
    if (d?.messages) setAll(d.messages);
  }, [token]);
  useEffect(() => {
    loadMessages();
    const timer = setInterval(() => { if (document.visibilityState === "visible") loadMessages(); }, MESSAGES_EVERY_MS);
    return () => clearInterval(timer);
  }, [loadMessages]);

  const css = <style dangerouslySetInnerHTML={{ __html: windowCss }} />;
  if (!view) return <div className="cw">{css}<main><p className="cw-empty" role={err ? "alert" : undefined}>{err || "Loading your orders…"}</p>{err && <p style={{ textAlign: "center" }}><button className="cw-btn" onClick={load}>Try again</button></p>}</main></div>;

  const done = (o: Order) => o.colours.length > 0 && o.colours.every(c => c.step === "delivered");
  const open = view.orders.filter(o => !done(o)), finished = view.orders.filter(done);
  const talk: Talk = { token, all, onSent: loadMessages };
  // An order that has left the page keeps its conversation here.
  const gone = [...new Set(all.map(m => m.orderId).filter((id): id is string => !!id && !view.orders.some(o => o.id === id)))];
  const toAnswer = view.dips.filter(d => !d.options.some(o => o.reply)).length;
  return (
    <div className="cw">
      {css}
      <header>
        <div className="cw-head">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {view.from.logoUrl && <img src={view.from.logoUrl} alt="" referrerPolicy="no-referrer" />}
          <div><p className="cw-from">{view.from.name}</p><h1>{view.customer}</h1></div>
          <button className="cw-btn cw-quiet" onClick={() => { load(); loadMessages(); }} disabled={busy}>{busy ? "Loading…" : "Refresh"}</button>
        </div>
      </header>
      <main>
        {err && <p role="alert" className="cw-err">{err}</p>}
        <section>
          <h2>Awaiting your approval{toAnswer > 0 && <span className="cw-count">{toAnswer}</span>}</h2>
          <p className="cw-sub">{!view.dips.length ? "Nothing is waiting for you. A lab dip appears here when we send you one." : toAnswer ? "Judge the colour on the lab dip we sent you, not on this screen. We dye only after you approve." : "Thank you. We have your answers and are saving them."}</p>
          {view.dips.map(d => <AnswerCard key={d.id} token={token} dip={d} onSaved={load} />)}
        </section>

        <section>
          <h2>Your orders</h2>
          {!open.length && !view.loose.length && <p className="cw-empty">Nothing is in work right now.</p>}
          {open.map(o => <OrderCard key={o.id} o={o} talk={talk} />)}
          {view.loose.length > 0 && (
            <article className="cw-card">
              <h3>{view.orders.length ? "Other goods with us" : "Goods with us"}</h3>
              {view.loose.map(l => (
                <div key={l.id} className="cw-colour">
                  <div className="cw-row"><Dot colour={l.colour} depth={l.depth} /><div className="cw-grow"><p className="cw-shade">{l.shade}</p><p className="cw-sub">{[l.lot && `Lot ${l.lot}`, `${fmt.weight(l.kg)} kg`].filter(Boolean).join(" · ")}</p></div><Due date={l.due} step={l.step} /></div>
                  <Track step={l.step} dip={l.labDip} />
                </div>
              ))}
            </article>
          )}
        </section>

        <section>
          <h2>Write to us</h2>
          <p className="cw-sub">About one order, please write under that order.</p>
          <article className="cw-card">
            <Chat {...talk} orderId={null} title="Ask about anything else" />
            {gone.map(id => <Chat key={id} {...talk} orderId={id} title="An earlier order" />)}
          </article>
        </section>

        {finished.length > 0 && <details className="cw-fold"><summary>Delivered orders ({finished.length})</summary>{finished.map(o => <OrderCard key={o.id} o={o} talk={talk} />)}</details>}
        <Papers title="Delivery papers" empty="Nothing has been delivered yet." rows={view.deliveries.map(d => ({ id: d.id, main: d.no ?? "Delivery", sub: `${formatDateShort(d.on)} · ${fmt.weight(d.qty)} ${d.uom ?? ""}`, href: `/customer-window/${token}/paper/delivery/${d.id}` }))} />
        <Papers title="Test reports" empty="A report appears here once your goods have passed." rows={view.reports.map(r => ({ id: r.id, main: `${r.no} · ${r.shade}`, sub: `${formatDateShort(r.on)} · Lot ${r.lot} · Passed`, href: `/customer-window/${token}/paper/report/${r.id}` }))} />
        {view.approved.length > 0 && (
          <details className="cw-fold"><summary>Colours you approved ({view.approved.length})</summary>
            <div className="cw-card">{view.approved.map(a => (
              <div key={a.no} className="cw-row cw-line"><Dot colour={a.colour} depth={a.depth} /><div className="cw-grow"><p className="cw-shade">{a.shade}</p><p className="cw-sub">{[a.colourRef, a.fabric].filter(Boolean).join(" · ")}</p></div><p className="cw-sub cw-right">{a.no}<br />{formatDateShort(a.on)}</p></div>
            ))}</div>
          </details>
        )}
        <p className="cw-foot">This page is private to {view.customer}. Anyone with its link can open it, so share it with care.{view.from.address && <><br />{view.from.name}, {view.from.address}</>}</p>
      </main>
    </div>
  );
}

function OrderCard({ o, talk }: { o: Order; talk: Talk }) {
  return (
    <article className="cw-card">
      <div className="cw-row"><h3 className="cw-grow">{o.yourRef ? `Your order ${o.yourRef}` : `Order ${o.orderNo}`}</h3><p className="cw-sub cw-right">{o.yourRef && <>{o.orderNo}<br /></>}{formatDateShort(o.orderDate)}</p></div>
      {o.colours.map(c => (
        <div key={c.id} className="cw-colour">
          <div className="cw-row">
            <Dot colour={c.colour} depth={c.depth} />
            <div className="cw-grow">
              <p className="cw-shade">{c.shade}</p>
              <p className="cw-sub">{[c.colourRef, ...c.fabrics.map(f => [f.name, f.style && `style ${f.style}`].filter(Boolean).join(", "))].filter(Boolean).join(" · ")}</p>
            </div>
            <Due date={c.due} step={c.step} />
          </div>
          <Track step={c.step} dip={c.labDip} colourOk={c.colourOk} />
          <p className="cw-sub">{[`${fmt.weight(c.ordered)} kg ordered`, `${fmt.weight(c.received)} kg received`, c.delivered > 0 && `${fmt.weight(c.delivered)} kg of it dyed and delivered`].filter(Boolean).join(" · ")}</p>
          {c.labDip && <p className={c.labDip === "yours" ? "cw-warn" : "cw-sub"}>{c.labDip === "yours" ? "Please approve the lab dip at the top of this page." : c.labDip === "answered" ? "Thank you for your answer. We are recording it now." : "We are matching this colour. The lab dip comes to you next."}</p>}
        </div>
      ))}
      <Chat {...talk} orderId={o.id} title="Messages about this order" />
    </article>
  );
}

function Dot({ colour, depth }: { colour: string | null; depth: string | null }) {
  const tone = shadeTone(colour, depth);
  return <span aria-hidden className="cw-dot" title="The plain colour, not the exact shade" style={tone ? { background: tone } : { borderStyle: "dashed" }} />;
}
function Due({ date, step }: { date: string | null; step: WindowStep }) {
  const e = expected(date, step, localToday());
  if (!e) return null;
  return "date" in e ? <p className="cw-sub cw-right">Expected<br /><b>{formatDateShort(e.date)}</b></p>
    : <p className="cw-sub cw-right"><b>New date to<br />be confirmed</b><br />was {formatDateShort(e.passed)}</p>;
}

/** The steps as a bar, with the one the goods are at said in words. Read aloud as "Dyeing, step 4 of 7". A colour approved early shows as done. */
function Track({ step, dip, colourOk }: { step: WindowStep; dip: DipState; colourOk?: boolean }) {
  const at = WINDOW_STEPS.indexOf(step), last = WINDOW_STEPS.length - 1, text = stepText(step, dip), yours = step === "approval" && dip === "yours";
  const early = !!colourOk && at < WINDOW_STEPS.indexOf("approval"), said = early ? `${text}. Colour approved` : text;
  return (
    <div className="cw-track" role="img" aria-label={`${said}, step ${at + 1} of ${last + 1}`}>
      <div className="cw-bar">{WINDOW_STEPS.map((s, i) => <span key={s} className={i < at || step === "delivered" || (early && s === "approval") ? "on" : i === at ? (yours ? "yours" : "now") : ""} />)}</div>
      <p className={step === "delivered" ? "cw-ok" : yours ? "cw-need" : ""}>{said}</p>
    </div>
  );
}

function Papers({ title, rows, empty }: { title: string; empty: string; rows: { id: string; main: string; sub: string; href: string }[] }) {
  return (
    <details className="cw-fold"><summary>{title} ({rows.length})</summary>
      {rows.length ? <div className="cw-card">{rows.map(r => (
        <a key={r.id} className="cw-row cw-line" href={r.href} target="_blank" rel="noopener noreferrer"><div className="cw-grow"><p className="cw-shade">{r.main}</p><p className="cw-sub">{r.sub}</p></div><span className="cw-open">Open</span></a>
      ))}</div> : <p className="cw-sub">{empty}</p>}
    </details>
  );
}
