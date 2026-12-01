"use client";

/**
 * The controls of "email these invoices", in two layouts over ONE state
 * (use-send-invoices.ts): SendPanel is the long drawer form, SendInline is the
 * compact version that sits in the Customer Inbox composer. The notices (how it
 * will split, what to check, which domains may be merged) are shared.
 */

import { useState } from "react";
import { AlertTriangle, Check, FileText } from "lucide-react";
import type { SendState } from "./use-send-invoices";

const inputCls = "w-full mt-1 text-[13px] border border-stone-700 rounded-lg px-3 py-2 bg-stone-800 text-stone-200 placeholder-stone-600 outline-none focus:ring-1 focus:ring-primary";

function Switch({ on, onClick, label }: { on: boolean; onClick: () => void; label: string }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} onClick={onClick}
      className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors ${on ? "bg-primary" : "bg-stone-600"}`}>
      <span className={`inline-block h-4 w-4 transform rounded-full bg-[#fff] shadow-sm transition-transform ${on ? "translate-x-6" : "translate-x-1"}`} />
    </button>
  );
}

/** What is about to happen and what to check, shared by both layouts. */
export function SendNotices({ s, short }: { s: SendState; short?: boolean }) {
  const { sendable, multiGroup, candidates, mergedDomains, setMergedDomains, noEmail } = s;
  return (
    <>
      {/* Stated plainly, because the count can be large and the old wording
          ("separate emails per domain") described something that was not safe. */}
      {multiGroup && (
        <div className="rounded-lg border border-stone-700 bg-stone-800/60 px-3 py-2.5 text-[12px] text-stone-300">
          <strong className="text-stone-100">{sendable.length} separate emails</strong>
          {short
            ? " — one per customer entity, each with its own reference number. Invoices go only to the contacts on them."
            : <> — one per customer
              entity. Invoices go only to the contacts on them: projects whose contacts sit on different
              company domains are sent separately, projects with several domains stay together, and personal
              mailboxes (Gmail, Outlook…) are never grouped by domain. Each email has its own reference number.</>}
        </div>
      )}
      {sendable.some(g => g.warnings.length > 0) && (
        <div className="rounded-lg bg-amber-500/10 border border-amber-500/30 px-3 py-2 text-[12px] text-amber-200 space-y-1">
          <div className="flex items-center gap-2 font-medium">
            <AlertTriangle size={14} className="shrink-0 text-amber-400" /> Check before sending
          </div>
          {sendable.filter(g => g.warnings.length > 0).map(g => (
            <div key={g.key}><span className="text-amber-100">{g.label}:</span> {g.warnings.join(" ")}</div>
          ))}
        </div>
      )}
      {/* Genuine shared-organisation merges: a CORPORATE domain used by more
          than one customer (a novated project, a shared auditor). Named,
          opt-in, one at a time. Consumer mailbox domains are never offered
          here — see lib/send-grouping.ts. */}
      {candidates.length > 0 && (
        <div className="rounded-lg border border-stone-700 bg-stone-800/40 px-3 py-2.5 text-[12px] space-y-2">
          <div className="text-stone-400">
            Some customers share a company domain. Combine them into one email only if the same
            person handles them:
          </div>
          {candidates.map(c => (
            <label key={c.domain} className="flex items-start gap-2 cursor-pointer text-stone-300 hover:text-white">
              <input
                type="checkbox"
                checked={mergedDomains.has(c.domain)}
                onChange={e => setMergedDomains(p => {
                  const n = new Set(p);
                  e.target.checked ? n.add(c.domain) : n.delete(c.domain);
                  return n;
                })}
                className="mt-0.5 rounded border-stone-600 accent-emerald-600 cursor-pointer" />
              <span>
                <span className="font-medium text-stone-200">@{c.domain}</span>
                <span className="text-stone-500"> — {c.custIds.length} customers: </span>
                <span className="text-stone-400">{c.custNames.slice(0, 4).join(", ")}{c.custNames.length > 4 ? `, +${c.custNames.length - 4} more` : ""}</span>
              </span>
            </label>
          ))}
        </div>
      )}
      {noEmail.length > 0 && (
        <div className="flex items-start gap-2 rounded-lg bg-amber-500/10 border border-amber-500/30 px-3 py-2 text-[12px] text-amber-200">
          <AlertTriangle size={14} className="mt-0.5 shrink-0 text-amber-400" />
          {noEmail.length} invoice{noEmail.length !== 1 ? "s have" : " has"} no email on file and will be skipped.
        </div>
      )}
    </>
  );
}

function CcRep({ s }: { s: SendState }) {
  const { ccRep, toggleCcRep, repInfo } = s;
  return (
    <>
      <label className="mt-1.5 flex items-center gap-2 text-[12px] text-stone-300 cursor-pointer">
        <input type="checkbox" checked={ccRep} onChange={e => toggleCcRep(e.target.checked)}
          className="w-3.5 h-3.5 rounded border-stone-600 accent-emerald-600 cursor-pointer" />
        CC the rep
        <span className="text-stone-500">
          {repInfo.names.length ? `(${repInfo.names.join(", ")})` : "(the rep on each customer or project)"}
        </span>
      </label>
      {ccRep && repInfo.missing.length > 0 && (
        <p className="text-[12px] text-amber-400 mt-1">No email address on file for {repInfo.missing.join(", ")}, so they will not be copied.</p>
      )}
    </>
  );
}

/** The drawer's body: every control, in the long form. */
export function SendPanel({ s }: { s: SendState }) {
  const { sendable, tos, setTos, cc, setCc, willSplit, emailTemplates, applyTemplate, subject, setSubject, body, setBody,
    attachStatement, setAttachStatement, attachPdf, setAttachPdf, includePortal, setIncludePortal } = s;
  return (
    <div className="space-y-3">
      <SendNotices s={s} />

      {/* Recipients. Addresses come from each customer's own contact record,
          so at bulk scale there is nothing to fill in — rendering 224
          editable To: fields would be unusable, and the reason the old
          screen felt manageable was that it only ever showed one card per
          DOMAIN, which is precisely what made it wrong. Small sends stay
          editable; large ones become a reviewable list. */}
      {sendable.length <= 8 ? (
        sendable.map(g => (
          <div key={g.key} className="rounded-lg border border-stone-800 bg-stone-800/40 p-3 space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[12px] font-semibold text-stone-200 truncate">{g.label}</span>
              <span className="text-[11px] text-stone-500 shrink-0">{g.rows.length} inv · {g.rows.map(r => `#${r.inv.invoiceNumber}`).slice(0, 4).join(", ")}{g.rows.length > 4 ? "…" : ""}</span>
            </div>
            <label className="text-[11px] font-medium text-stone-400">To</label>
            <input value={tos[g.key] ?? g.emails.join(", ")}
              onChange={e => setTos(p => ({ ...p, [g.key]: e.target.value }))}
              placeholder="email@example.com" className={inputCls} />
          </div>
        ))
      ) : (
        <div className="rounded-lg border border-stone-800 bg-stone-800/40">
          <div className="flex items-center justify-between px-3 py-2 border-b border-stone-800 text-[11px] text-stone-500">
            <span>Recipients — from each customer's contact record</span>
            <span className="tabular-nums">{sendable.length} emails</span>
          </div>
          <div className="max-h-52 overflow-auto divide-y divide-stone-800/70">
            {sendable.map(g => (
              <div key={g.key} className="flex items-baseline justify-between gap-3 px-3 py-1.5 text-[11px]">
                <span className="text-stone-300 truncate min-w-0">{g.label}</span>
                <span className="text-stone-500 truncate min-w-0 flex-1 text-right">{g.emails.join(", ")}</span>
                <span className="text-stone-500 tabular-nums shrink-0">{g.rows.length} inv</span>
              </div>
            ))}
          </div>
        </div>
      )}

      <div>
        <label className="text-[11px] font-medium text-stone-400">CC {willSplit && <span className="text-stone-500">(applied to every email)</span>}</label>
        <input value={cc} onChange={e => setCc(e.target.value)} placeholder="optional" className={inputCls} />
        <CcRep s={s} />
      </div>
      {emailTemplates.length > 0 && (
        <div>
          <label className="text-[11px] font-medium text-stone-400 flex items-center gap-1.5"><FileText size={11} /> Apply template</label>
          <select
            onChange={e => { if (e.target.value) applyTemplate(e.target.value); e.target.value = ""; }}
            defaultValue=""
            className="w-full mt-1 text-[13px] border border-stone-700 rounded-lg px-3 py-2 bg-stone-800 text-stone-200 outline-none focus:ring-1 focus:ring-primary"
          >
            <option value="" disabled>Select a template…</option>
            {emailTemplates.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
        </div>
      )}
      <div>
        <label className="text-[11px] font-medium text-stone-400">Subject</label>
        <input value={subject} onChange={e => setSubject(e.target.value)} className={inputCls} />
      </div>
      <div>
        <label className="text-[11px] font-medium text-stone-400">Message</label>
        <textarea value={body} onChange={e => setBody(e.target.value)} rows={8} className={`${inputCls} resize-none`} />
      </div>

      <div className="flex items-center justify-between rounded-lg border border-stone-800 bg-stone-800/40 px-3 py-2.5">
        <div>
          <div className="text-[13px] font-medium text-stone-200">Attach statement of open invoices</div>
          <div className="text-[11px] text-stone-500">{attachStatement ? (willSplit ? "A statement of each email's own invoices will be attached." : "The same statement PDF as Export will be attached.") : "No statement attached."}</div>
        </div>
        <Switch on={attachStatement} onClick={() => setAttachStatement(v => !v)} label="Attach statement" />
      </div>
      <div className="flex items-center justify-between rounded-lg border border-stone-800 bg-stone-800/40 px-3 py-2.5">
        <div>
          <div className="text-[13px] font-medium text-stone-200">Attach invoice PDF</div>
          <div className="text-[11px] text-stone-500">{attachPdf ? "Each invoice PDF will be attached." : "No individual invoice PDFs attached."}</div>
        </div>
        <Switch on={attachPdf} onClick={() => setAttachPdf(v => !v)} label="Attach invoice PDF" />
      </div>
      <div className="flex items-center justify-between rounded-lg border border-stone-800 bg-stone-800/40 px-3 py-2.5">
        <div>
          <div className="text-[13px] font-medium text-stone-200">Include customer portal link</div>
          <div className="text-[11px] text-stone-500">{includePortal ? "A \"View & Respond\" button will be included." : "No portal link — recipients reply by email only."}</div>
        </div>
        <Switch on={includePortal} onClick={() => setIncludePortal(v => !v)} label="Include customer portal link" />
      </div>
      <p className="text-[11px] text-stone-500">Sent in the standard branded format with an invoice table. The text above is the intro message.</p>
    </div>
  );
}

function Pill({ on, onClick, children }: { on: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" role="switch" aria-checked={on} onClick={onClick}
      className={`inline-flex items-center gap-1 h-7 px-2.5 rounded-full text-[12px] ring-1 ${on ? "bg-stone-200 text-stone-950 ring-stone-200" : "bg-stone-900 text-stone-400 ring-stone-700 hover:text-white"}`}>
      {on && <Check size={11} />}{children}
    </button>
  );
}

const MAX_INLINE_TO = 3;
const inlineCls = "h-8 w-full rounded-md bg-stone-900 ring-1 ring-stone-700 px-2.5 text-[13px] text-white placeholder:text-stone-500";

/** The compact version for the composer: To, CC, subject and what to attach,
 *  above the message box. The message itself is the composer's own textarea. */
export function SendInline({ s }: { s: SendState }) {
  const { sendable, tos, setTos, cc, setCc, subject, setSubject, willSplit,
    attachStatement, setAttachStatement, attachPdf, setAttachPdf, includePortal, setIncludePortal } = s;
  const [all, setAll] = useState(false);
  const shown = all ? sendable : sendable.slice(0, MAX_INLINE_TO);
  return (
    <div className="grid gap-2">
      <SendNotices s={s} short />
      <div className="grid grid-cols-[44px_1fr] gap-x-2 gap-y-1.5 items-center text-[12px] text-stone-400">
        {shown.map(g => (
          <div key={g.key} className="contents">
            <label htmlFor={`to-${g.key}`}>To</label>
            <div className="min-w-0">
              {willSplit && <div className="text-[11px] text-stone-500 truncate mb-0.5">{g.label} · {g.rows.length} invoice{g.rows.length === 1 ? "" : "s"}</div>}
              <input id={`to-${g.key}`} value={tos[g.key] ?? g.emails.join(", ")} onChange={e => setTos(p => ({ ...p, [g.key]: e.target.value }))}
                placeholder="email@example.com" className={inlineCls} />
            </div>
          </div>
        ))}
        {sendable.length > MAX_INLINE_TO && (
          <>
            <span />
            <button type="button" onClick={() => setAll(v => !v)} className="justify-self-start text-[12px] underline text-stone-300">
              {all ? "Show fewer recipients" : `Show all ${sendable.length} recipients`}
            </button>
          </>
        )}
        <label htmlFor="send-cc">CC</label>
        <div className="min-w-0">
          <input id="send-cc" value={cc} onChange={e => setCc(e.target.value)} placeholder={willSplit ? "optional, applied to every email" : "optional"} className={inlineCls} />
          <CcRep s={s} />
        </div>
        <label htmlFor="send-subject">Subject</label>
        <input id="send-subject" value={subject} onChange={e => setSubject(e.target.value)} className={inlineCls} />
      </div>
      <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="What to include">
        <span className="text-[12px] text-stone-400 mr-1">Include</span>
        <Pill on={attachStatement} onClick={() => setAttachStatement(v => !v)}>Statement</Pill>
        <Pill on={attachPdf} onClick={() => setAttachPdf(v => !v)}>Invoice PDFs</Pill>
        <Pill on={includePortal} onClick={() => setIncludePortal(v => !v)}>Portal link</Pill>
      </div>
    </div>
  );
}
