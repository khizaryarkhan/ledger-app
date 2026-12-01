"use client";

/**
 * The conversation: everything said to and by one customer, newest at the
 * bottom, and one composer to add to it. Presentation only; the parent owns the
 * data and does the saving.
 */

import { useEffect, useRef, useState } from "react";
import { ArrowLeft, Send } from "lucide-react";
import { formatDateShort } from "@/lib/format";
import type { ThreadItem } from "@/lib/conversation-thread";

export type Mode = "email" | "note" | "call" | "commit";

const TEMPLATES: [string, string][] = [
  ["Acknowledge", "Hello {first},\n\nThank you for letting us know about {inv}. We are looking into it and will come back to you shortly."],
  ["Ask for a certificate", "Hello {first},\n\nCould you send the certificate or valuation for {inv} so we can confirm the position?"],
  ["Confirm payment date", "Hello {first},\n\nCould you confirm the date you expect to pay {inv}?"],
];

const timeOf = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

function Body({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const long = text.length > 420;
  return (
    <>
      <div className={`whitespace-pre-wrap break-words ${long && !open ? "line-clamp-6" : ""}`}>{text}</div>
      {long && <button onClick={() => setOpen(v => !v)} className="mt-1 text-[12px] underline opacity-80">{open ? "Show less" : "Show more"}</button>}
    </>
  );
}

function Chips({ item, onFlash }: { item: ThreadItem; onFlash: (invoiceId: string) => void }) {
  if (!item.invoiceIds.length && !item.ref) return null;
  return (
    <div className="flex flex-wrap items-center gap-1.5 mt-1.5">
      {item.invoiceIds.map((id, i) => (
        <button key={id} onClick={() => onFlash(id)} title="Show this invoice"
          className="text-[12px] font-medium px-1.5 py-px rounded bg-stone-700/60 hover:bg-stone-700 text-stone-100">#{item.invoiceNumbers[i] ?? id.slice(0, 6)}</button>
      ))}
      {item.ref && <span className="text-[11px] opacity-70">Ref {item.ref}</span>}
    </div>
  );
}

const DISPUTE_TONE: Record<string, string> = { Open: "text-amber-400", "Under Review": "text-stone-300", Resolved: "text-emerald-400", Rejected: "text-stone-300" };

function Message({ item, onFlash, onQuote, onAck, onResolve, busy }: {
  item: ThreadItem; onFlash: (id: string) => void; onQuote: (it: ThreadItem) => void;
  onAck: (it: ThreadItem) => void; onResolve: (it: ThreadItem) => void; busy: boolean;
}) {
  const t = timeOf(item.at);
  if (item.kind === "event") {
    return <div className="self-center text-[12px] text-stone-400 text-center max-w-[90%]">{item.subject || item.body} · {t}</div>;
  }
  if (item.kind === "note") {
    return (
      <div className="self-stretch ml-auto max-w-[640px] w-full rounded-lg border border-dashed border-amber-500/40 bg-amber-500/10 px-3 py-2 text-[13px] text-stone-100">
        <div className="text-[12px] font-semibold flex flex-wrap gap-x-2">
          <span>{item.who}</span><span className="font-normal text-amber-400">Only your team can see this · {t}</span>
        </div>
        <Body text={item.body} />
      </div>
    );
  }
  if (item.kind === "dispute") {
    const open = item.status === "Open", review = item.status === "Under Review";
    return (
      <div className="self-start max-w-[560px] w-full rounded-lg border border-stone-700 border-l-4 border-l-rose-500/70 bg-stone-900 px-3 py-2.5">
        <div className="text-[12px] font-semibold text-stone-300 uppercase tracking-wider">Dispute · {item.category}</div>
        <div className="text-[13px] text-white mt-0.5 break-words">{item.body || "No reason given."}</div>
        <Chips item={item} onFlash={onFlash} />
        <div className="text-[12px] text-stone-400 mt-1.5 flex flex-wrap gap-x-3">
          <span>{item.who} · {t}</span>
          <span className={`font-semibold ${DISPUTE_TONE[item.status ?? ""] ?? ""}`}>{item.status}{item.outcome ? ` · ${item.outcome}` : ""}</span>
        </div>
        {(open || review) && (
          <div className="mt-2 flex gap-2">
            {open && <button disabled={busy} onClick={() => onAck(item)} className="h-7 px-2.5 rounded-md text-[12px] font-medium bg-stone-800 ring-1 ring-stone-700 text-stone-200 hover:text-white disabled:opacity-50">Acknowledge</button>}
            <button disabled={busy} onClick={() => onResolve(item)} className="h-7 px-2.5 rounded-md text-[12px] font-medium bg-stone-800 ring-1 ring-stone-700 text-stone-200 hover:text-white disabled:opacity-50">Resolve…</button>
          </div>
        )}
      </div>
    );
  }
  if (item.kind === "commit") {
    return (
      <div className="self-start max-w-[560px] w-full rounded-lg border border-stone-700 border-l-4 border-l-emerald-500/70 bg-stone-900 px-3 py-2.5">
        <div className="text-[12px] font-semibold text-stone-300 uppercase tracking-wider">
          Committed to pay{item.commitDate ? ` on ${formatDateShort(item.commitDate)}` : ""}
        </div>
        {item.body && <div className="text-[13px] text-white mt-0.5 break-words">{item.body}</div>}
        <Chips item={item} onFlash={onFlash} />
        <div className="text-[12px] text-stone-400 mt-1.5 flex flex-wrap gap-x-3">
          <span>{item.who} · {t}</span>
          <span className={`font-semibold ${item.commitBroken ? "text-amber-400" : "text-stone-300"}`}>{item.commitBroken ? "Date passed, not paid" : item.status}</span>
        </div>
      </div>
    );
  }
  const out = item.kind === "email-out" || item.kind === "call";
  return (
    <div className={`max-w-[min(560px,82%)] rounded-lg px-3 py-2 text-[13px] break-words ${out ? "self-end bg-stone-800 ring-1 ring-emerald-500/40 text-white rounded-tr-sm" : "self-start bg-stone-900 ring-1 ring-stone-800 text-stone-100 rounded-tl-sm"}`}>
      <div className="text-[12px] font-semibold opacity-80">
        {item.kind === "call" ? `Call logged by ${item.who}` : item.who}{out && item.to && item.kind !== "call" ? ` · to ${item.to}` : ""}
      </div>
      {item.subject && item.kind !== "call" && <div className="text-[13px] font-semibold mt-0.5">{item.subject}</div>}
      <div className="mt-0.5"><Body text={item.body} /></div>
      <Chips item={item} onFlash={onFlash} />
      <div className="mt-1 flex items-center gap-3 text-[12px] opacity-75">
        <span>{t}</span>
        {item.kind === "email-out" && <span>Sent</span>}
        {item.kind === "email-in" && <button onClick={() => onQuote(item)} className="underline">Reply to this</button>}
      </div>
    </div>
  );
}

export function ThreadPane(p: {
  name: string; firstName: string; sub: string;
  items: ThreadItem[];
  projects: { id: string; name: string }[]; project: string; onProject: (id: string) => void;
  mode: Mode; onMode: (m: Mode) => void;
  draft: string; onDraft: (v: string) => void;
  quote: ThreadItem | null; onQuote: (it: ThreadItem | null) => void;
  tickedNumbers: string[];
  onFlash: (invoiceId: string) => void;
  onReview: () => void;
  onNote: (text: string) => void;
  onCall: (outcome: string, text: string) => void;
  onCommit: (date: string, text: string) => void;
  onAck: (it: ThreadItem) => void; onResolve: (it: ThreadItem) => void;
  busy: boolean; onBack: () => void; onDetails: () => void;
  inputRef: React.RefObject<HTMLTextAreaElement>;
}) {
  const stream = useRef<HTMLDivElement>(null);
  const [outcome, setOutcome] = useState("Spoke to them");
  const [date, setDate] = useState("");
  useEffect(() => { const s = stream.current; if (s) s.scrollTop = s.scrollHeight; }, [p.items.length, p.name]);

  const invText = p.tickedNumbers.length ? (p.tickedNumbers.length === 1 ? `invoice #${p.tickedNumbers[0]}` : `invoices ${p.tickedNumbers.map(n => "#" + n).join(", ")}`) : "your open invoices";
  const note = p.mode === "note";
  const submit = () => {
    const text = p.draft.trim();
    if (p.mode === "email") { if (text) p.onReview(); }
    else if (p.mode === "note") { if (text) p.onNote(text); }
    else if (p.mode === "call") { if (text) p.onCall(outcome, text); }
    else if (date && p.tickedNumbers.length) p.onCommit(date, text);
  };

  let lastDay = "";
  const modes: [Mode, string][] = [["email", "Email customer"], ["note", "Internal note"], ["call", "Log a call"], ["commit", "Record a commitment"]];
  return (
    <div className="flex flex-col min-w-0 min-h-0 flex-1">
      <div className="px-5 py-3 border-b border-stone-800 flex items-center gap-3">
        <button onClick={p.onBack} className="lg:hidden text-stone-400 hover:text-white" aria-label="Back to customers"><ArrowLeft size={16} /></button>
        <div className="min-w-0 flex-1">
          <div className="text-[15px] font-semibold text-white truncate">{p.name}</div>
          <div className="text-[12px] text-stone-400 truncate">{p.sub}</div>
        </div>
        <button onClick={p.onDetails} className="xl:hidden h-8 px-3 rounded-md text-[12px] font-medium bg-stone-800 ring-1 ring-stone-700 text-stone-200">Details</button>
      </div>
      {p.projects.length > 1 && (
        <div className="px-5 py-2 border-b border-stone-800 flex flex-wrap gap-1.5" role="group" aria-label="Filter by project">
          {[{ id: "all", name: "All projects" }, ...p.projects].map(x => (
            <button key={x.id} onClick={() => p.onProject(x.id)} aria-pressed={p.project === x.id}
              className={`h-7 px-2.5 rounded-full text-[12px] ring-1 ${p.project === x.id ? "bg-stone-200 text-stone-950 ring-stone-200" : "bg-stone-900 text-stone-300 ring-stone-700 hover:text-white"}`}>{x.name}</button>
          ))}
        </div>
      )}
      <div ref={stream} className="flex-1 min-h-0 overflow-y-auto px-5 py-4 flex flex-col gap-1.5" aria-live="polite">
        {p.items.length === 0 && <div className="m-auto text-center text-[13px] text-stone-400">Nothing has been sent or received yet.<br />Write the first message below.</div>}
        {p.items.map(it => {
          const head = it.day !== lastDay ? <div key={`d-${it.day}-${it.key}`} className="self-center text-[12px] text-stone-300 bg-stone-800 rounded-full px-3 py-0.5 mt-3 mb-1">{formatDateShort(it.day)}</div> : null;
          lastDay = it.day;
          return (
            <div key={it.key} className="contents">
              {head}
              <Message item={it} onFlash={p.onFlash} onQuote={p.onQuote} onAck={p.onAck} onResolve={p.onResolve} busy={p.busy} />
            </div>
          );
        })}
      </div>
      <div className={`border-t px-4 pt-2.5 pb-3 grid gap-2 ${note ? "bg-amber-500/10 border-amber-500/40" : "border-stone-800"}`}>
        <div className="flex flex-wrap gap-1" role="group" aria-label="Message type">
          {modes.map(([m, l]) => (
            <button key={m} onClick={() => p.onMode(m)} aria-pressed={p.mode === m}
              className={`h-7 px-2.5 rounded-md text-[13px] font-medium ${p.mode === m ? "bg-stone-800 text-white" : "text-stone-400 hover:text-stone-200"}`}>{l}</button>
          ))}
        </div>
        {p.mode === "email" && p.quote && (
          <div className="flex items-start justify-between gap-2 border-l-4 border-emerald-500/60 bg-stone-900 rounded px-2.5 py-1.5 text-[12px] text-stone-300">
            <span className="line-clamp-2">Replying to {p.quote.who}: “{p.quote.body}”</span>
            <button onClick={() => p.onQuote(null)} className="underline flex-shrink-0">Remove</button>
          </div>
        )}
        {p.mode === "email" && (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[12px] text-stone-400">Quick replies</span>
            {TEMPLATES.map(([l, t]) => (
              <button key={l} onClick={() => { p.onDraft(t.replace("{first}", p.firstName).replace("{inv}", invText)); p.inputRef.current?.focus(); }}
                className="h-6 px-2 rounded-full text-[12px] ring-1 ring-stone-700 bg-stone-900 text-stone-300 hover:text-white">{l}</button>
            ))}
          </div>
        )}
        {p.mode === "call" && (
          <label className="flex items-center gap-2 text-[13px] text-stone-300">Outcome
            <select value={outcome} onChange={e => setOutcome(e.target.value)} className="h-8 rounded-md bg-stone-900 ring-1 ring-stone-700 text-[13px] text-white px-2">
              <option>Spoke to them</option><option>Left a message</option><option>No answer</option>
            </select>
          </label>
        )}
        {p.mode === "commit" && (
          <label className="flex items-center gap-2 text-[13px] text-stone-300">Pays on
            <input type="date" value={date} onChange={e => setDate(e.target.value)} className="h-8 rounded-md bg-stone-900 ring-1 ring-stone-700 text-[13px] text-white px-2" />
          </label>
        )}
        <textarea ref={p.inputRef} value={p.draft} onChange={e => p.onDraft(e.target.value)}
          onKeyDown={e => { if ((e.ctrlKey || e.metaKey) && e.key === "Enter") { e.preventDefault(); submit(); } }}
          aria-label="Message" rows={3}
          placeholder={p.mode === "email" ? `Write to ${p.firstName}…` : note ? "Write a note for your team…" : p.mode === "call" ? "What was said?" : "What did they say? (optional)"}
          className="w-full rounded-md bg-stone-900 ring-1 ring-stone-700 px-3 py-2 text-[13px] text-white placeholder:text-stone-500 resize-y min-h-[72px]" />
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-[12px] text-stone-400 flex-1 min-w-[180px]">
            {p.mode === "email" && (p.tickedNumbers.length ? `Includes ${p.tickedNumbers.length} ticked invoice${p.tickedNumbers.length === 1 ? "" : "s"}. ` : "Tick invoices on the right, or the review will offer the ones you can collect. ") + "You review it before it goes."}
            {note && "Only your team sees this. The customer never does."}
            {p.mode === "call" && "Saved on the customer's timeline."}
            {p.mode === "commit" && (p.tickedNumbers.length ? `Applies to ${p.tickedNumbers.length} ticked invoice${p.tickedNumbers.length === 1 ? "" : "s"}.` : "Tick the invoices this covers on the right.")}
          </span>
          <button onClick={submit} disabled={p.busy || (p.mode === "commit" ? !date || !p.tickedNumbers.length : !p.draft.trim())}
            className="inline-flex items-center gap-1.5 h-8 px-3 rounded-md text-[12px] font-medium bg-primary text-white disabled:opacity-40 disabled:cursor-not-allowed">
            <Send size={12} /> {p.mode === "email" ? "Review & send" : note ? "Add note" : p.mode === "call" ? "Save call" : "Record"}
          </button>
        </div>
      </div>
    </div>
  );
}
