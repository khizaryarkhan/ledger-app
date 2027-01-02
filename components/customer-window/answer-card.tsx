"use client";

/** One colour waiting for the customer: each lab dip sent, and their answer to it. */

import { useState } from "react";
import { shadeTone } from "@/components/shade-name";
import { formatDateShort } from "@/lib/format";
import { DIP_REASONS, dipName, type DipDecision } from "@/lib/dyeing/lab-dips";
import type { WindowView } from "@/lib/dyeing/customer-window-server";

type Dip = WindowView["dips"][number];
type Option = Dip["options"][number];
const NAME = "customer-window-name";
/** The name typed last time on this device. A browser that keeps nothing just asks again. */
const lastName = () => { try { return window.localStorage.getItem(NAME) ?? ""; } catch { return ""; } };
const SAID: Record<string, string> = { Approved: "You approved", Adjust: "You asked us to change", Rejected: "You rejected" };

export function AnswerCard({ token, dip, onSaved }: { token: string; dip: Dip; onSaved: () => void }) {
  const [at, setAt] = useState<{ id: string; decision: DipDecision } | null>(null);
  const [f, setF] = useState({ reason: "", note: "", saidBy: "" });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const tone = shadeTone(dip.colour, dip.depth), answered = dip.options.some(o => o.reply);
  const open = (o: Option, decision: DipDecision) => { setErr(""); setAt({ id: o.id, decision }); setF({ reason: o.reply?.reason ?? "", note: o.reply?.note ?? "", saidBy: o.reply?.saidBy ?? lastName() }); };

  async function send() {
    if (!at) return;
    if (at.decision !== "Approved" && !f.reason) return setErr("Say what is wrong with the colour.");
    if (!f.saidBy.trim()) return setErr("Please give your name.");
    setBusy(true); setErr("");
    try {
      const r = await fetch(`/api/customer-window/${token}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ dipId: at.id, decision: at.decision, ...f }) });
      const d = await r.json().catch(() => null);
      if (!r.ok) return setErr(d?.error || "Your answer was not saved. Please try again.");
      try { window.localStorage.setItem(NAME, f.saidBy.trim()); } catch { /* the answer is saved; only the name is not remembered */ }
      setAt(null); onSaved();
    } catch { setErr("Your answer was not saved. Check your connection and try again."); } finally { setBusy(false); }
  }

  return (
    <article className={`cw-card ${answered ? "" : "need"}`}>
      <div className="cw-row">
        <span aria-hidden className="cw-dot" style={tone ? { background: tone } : { borderStyle: "dashed" }} />
        <div className="cw-grow">
          <h3>{dip.shade}</h3>
          <p className="cw-sub">{[dip.colourRef, dip.fabric, dip.light && `judge under ${dip.light}`].filter(Boolean).join(" · ")}</p>
        </div>
        <p className="cw-sub cw-right">{dip.yourRef ? <>Your no. {dip.yourRef}<br /></> : null}{dip.sampleNo}</p>
      </div>
      {dip.options.map(o => {
        const here = at?.id === o.id ? at.decision : null;
        return (
          <div key={o.id} className="cw-option">
            <p><b>{dipName(o)}</b> <span className="cw-sub">sent {formatDateShort(o.sentOn)}</span></p>
            {o.reply && !here && <p className="cw-said">{SAID[o.reply.decision]} this{o.reply.reason ? `: ${DIP_REASONS[o.reply.reason]?.toLowerCase()}` : ""}. {o.reply.saidBy}</p>}
            <div className="cw-btns" role="group" aria-label={`Your answer to ${dipName(o)}`}>
              {o.reply && !here ? <button className="cw-btn cw-quiet" onClick={() => open(o, o.reply!.decision as DipDecision)}>Change my answer</button> : (
                (["Approved", "Adjust", "Rejected"] as const).map(d => <button key={d} className={`cw-btn ${here === d ? "picked" : !here && d === "Approved" ? "go" : ""}`} aria-pressed={here === d} onClick={() => open(o, d)}>{{ Approved: "Approve", Adjust: "Nearly right", Rejected: "Reject" }[d]}</button>)
              )}
            </div>
            {here && (
              <form onSubmit={e => { e.preventDefault(); void send(); }}>
                {here !== "Approved" && <>
                  <label id={`why-${o.id}`}>What is wrong?</label>
                  <div className="cw-btns" role="group" aria-labelledby={`why-${o.id}`}>{Object.entries(DIP_REASONS).map(([k, v]) => <button key={k} type="button" aria-pressed={f.reason === k} className={`cw-btn cw-quiet ${f.reason === k ? "picked" : ""}`} onClick={() => setF(x => ({ ...x, reason: k }))}>{v}</button>)}</div>
                </>}
                <label>Your name<input value={f.saidBy} maxLength={80} autoComplete="name" onChange={e => setF(x => ({ ...x, saidBy: e.target.value }))} /></label>
                <label>Note (if needed)<textarea rows={2} value={f.note} maxLength={500} onChange={e => setF(x => ({ ...x, note: e.target.value }))} /></label>
                {err && <p role="alert" className="cw-err">{err}</p>}
                <div className="cw-btns"><button type="submit" className="cw-btn go" disabled={busy}>{busy ? "Sending…" : here === "Approved" ? "Yes, dye to this colour" : "Send my answer"}</button><button type="button" className="cw-btn" disabled={busy} onClick={() => setAt(null)}>Cancel</button></div>
              </form>
            )}
          </div>
        );
      })}
    </article>
  );
}
