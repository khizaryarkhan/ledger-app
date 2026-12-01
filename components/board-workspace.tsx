"use client";

/**
 * Collections Board — Workspace view. A queue of customers on the left (who
 * needs me today, what can actually be collected, who is waiting and until
 * when), and the selected customer on the right with a way to act on it.
 *
 * It reads the same rows the List view gets and the same next-action rules.
 * Sending goes through the existing SendInvoicesModal (review step, one email
 * per customer entity, its own reference number), so nothing new can send
 * without being reviewed first.
 */

import { useMemo, useState } from "react";
import Link from "next/link";
import { ChevronRight, CheckCircle2, Clock, Inbox, Moon, Send } from "lucide-react";
import { fmt, formatDateShort, localToday } from "@/lib/format";
import type { BoardRow } from "@/components/board-list";
import { SendInvoicesModal } from "@/components/send-invoices-modal";
import {
  buildWorkspace, batchCandidates, comingUp, groupComingUp, classifyInvoice, mergeMoney, sumMoney, addDaysYmd,
  type ComingEvent, type CollectInfo, type InvoiceClass, type Money, type WorkspaceCustomer,
  type WorkspaceInvoice, type WorkspaceSection,
} from "@/lib/workspace-queue";

const SECTION_META: Record<WorkspaceSection, { title: string; hint: string }> = {
  now:  { title: "Needs you today",   hint: "Something is waiting for a person" },
  done: { title: "Done today",        hint: "Chased today. Nothing more until they come back" },
  wait: { title: "Waiting",           hint: "Waiting on the customer or a colleague" },
  idle: { title: "Nothing due yet",   hint: "No invoice has fallen due" },
};

const CLASS_LABEL: Partial<Record<InvoiceClass, string>> = {
  disputed: "Disputed", committed: "Committed", owner: "With a colleague", held: "Held",
};

/** Rows of the "Coming up" list shown before "Show all". */
const COMING_VISIBLE = 5;

/** The viewer's local calendar day of a timestamp, as YYYY-MM-DD. */
function localDay(ts: string): string {
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export function toWorkspaceInvoices(rows: BoardRow[], comments: any[]): WorkspaceInvoice[] {
  const chases: Record<string, number> = {};
  const lastOut: Record<string, number> = {};
  const lastIn: Record<string, number> = {};
  for (const c of comments ?? []) {
    if (!c.invoiceId || c.isDraft) continue;
    const t = new Date(c.sentAt ?? c.createdAt ?? 0).getTime();
    if (c.direction === "Outbound" && (c.channel === "Email" || c.channel === "Chase")) {
      chases[c.invoiceId] = (chases[c.invoiceId] ?? 0) + 1;
      lastOut[c.invoiceId] = Math.max(lastOut[c.invoiceId] ?? 0, t);
    } else if (c.direction === "Inbound") {
      lastIn[c.invoiceId] = Math.max(lastIn[c.invoiceId] ?? 0, t);
    }
  }
  return rows.map(r => {
    const id = r.inv.id as string;
    return {
      id,
      custId: r.custId,
      custName: r.custName,
      projName: r.projName,
      invoiceNumber: r.inv.invoiceNumber ?? "",
      bal: r.bal,
      currency: r.inv.currency ?? "USD",
      days: r.days,
      dueDate: r.inv.dueDate ?? null,
      email: r.email,
      stageLabel: r.stageLabel,
      promiseDate: r.inv.promiseDate ?? null,
      hasOpenDispute: !!r.inv.hasOpenDispute,
      escalatedToName: r.inv.escalatedToName ?? null,
      lastChaseDay: r.lastSent ? localDay(r.lastSent) : null,
      daysSinceChase: r.lastSent ? Math.max(0, Math.floor((Date.now() - new Date(r.lastSent).getTime()) / 86400000)) : null,
      chaseCount: chases[id] ?? 0,
      // A customer reply newer than our last outbound email is waiting for an answer.
      unreadReply: (lastIn[id] ?? 0) > (lastOut[id] ?? 0),
    };
  });
}

function Money({ m }: { m: Money }) {
  const entries = Object.entries(m).filter(([, v]) => v > 0);
  if (entries.length === 0) return <>—</>;
  return <>{entries.map(([c, v], i) => <span key={c}>{i > 0 && " · "}{fmt.money(v, c)}</span>)}</>;
}

function blockedParts(ci: CollectInfo): string[] {
  const part = (m: Money, label: string) => {
    const e = Object.entries(m).filter(([, v]) => v > 0);
    return e.length ? [`${e.map(([c, v]) => fmt.money(v, c)).join(" · ")} ${label}`] : [];
  };
  return [...part(ci.disputed, "disputed"), ...part(ci.committed, "committed"), ...part(ci.withOwner, "with a colleague"), ...part(ci.held, "held")];
}

const WEEKDAY = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
function dayLabel(ymd: string, today: string): string {
  if (ymd === today) return "Today";
  if (ymd === addDaysYmd(today, 1)) return "Tomorrow";
  const [y, m, d] = ymd.split("-").map(Number);
  return `${WEEKDAY[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]} ${String(d).padStart(2, "0")}`;
}

const EVENT_META: Record<ComingEvent["kind"], { tag: string; tone: string; text: (e: ComingEvent) => string }> = {
  commitment: { tag: "Committed", tone: "text-emerald-400", text: e => `Committed to pay ${e.count} invoice${e.count === 1 ? "" : "s"}. Check the money arrived.` },
  chase:      { tag: "Chase",     tone: "text-sky-400",     text: () => "Time to chase again if there is no reply." },
  due:        { tag: "Falls due", tone: "text-amber-400",   text: e => `${e.count} invoice${e.count === 1 ? "" : "s"} fall${e.count === 1 ? "s" : ""} due. A friendly heads-up now helps.` },
};

export function BoardWorkspace({ rows, comments, orgName, orgLogoUrl, refresh, toast }: {
  rows: BoardRow[];
  comments: any[];
  orgName?: string;
  orgLogoUrl?: string | null;
  refresh: () => void;
  toast?: (m: string, t?: string) => void;
}) {
  const today = localToday();
  const customers = useMemo(
    () => buildWorkspace(toWorkspaceInvoices(rows, comments), today),
    [rows, comments, today],
  );
  const [picked, setPicked] = useState<string | null>(null);
  const [sendIds, setSendIds] = useState<string[] | null>(null);
  const selected = customers.find(c => c.custId === picked) ?? customers.find(c => c.section === "now") ?? customers[0] ?? null;
  const events = useMemo(() => comingUp(customers, today), [customers, today]);
  const comingRows = useMemo(() => groupComingUp(events), [events]);
  const [showAllComing, setShowAllComing] = useState(false);
  const [openChaseDays, setOpenChaseDays] = useState<Set<string>>(new Set());
  const visibleComing = showAllComing ? comingRows : comingRows.slice(0, COMING_VISIBLE);
  const batch = useMemo(() => batchCandidates(customers), [customers]);
  const rowById = useMemo(() => new Map(rows.map(r => [r.inv.id as string, r])), [rows]);

  const nowList = customers.filter(c => c.section === "now");
  const counts = useMemo(() => {
    const n: Record<WorkspaceSection, number> = { now: 0, done: 0, wait: 0, idle: 0 };
    customers.forEach(c => { n[c.section]++; });
    return n;
  }, [customers]);
  const nowCash = mergeMoney(nowList.map(c => c.ci.coll));

  if (customers.length === 0) {
    return <div className="flex-1 flex items-center justify-center text-[13px] text-stone-400">No open invoices match the current filters.</div>;
  }

  const sendRows = (sendIds ?? []).map(id => rowById.get(id)).filter((r): r is BoardRow => !!r);
  const sections: WorkspaceSection[] = ["now", "done", "wait", "idle"];

  return (
    <div className="flex-1 min-h-0 flex">
      <aside className="w-[400px] flex-shrink-0 border-r border-stone-800 overflow-y-auto" aria-label="Customer queue">
        <div className="p-4 border-b border-stone-800">
          {counts.now > 0 ? (
            <p className="text-[13px] text-stone-200">
              <span className="font-semibold text-white">{counts.now}</span> customer{counts.now === 1 ? "" : "s"} need you today
              {sumMoney(nowCash) > 0 && <> · <span className="font-semibold text-white tabular-nums"><Money m={nowCash} /></span> to collect</>}
            </p>
          ) : (
            <p className="text-[13px] text-stone-200 flex items-center gap-2"><CheckCircle2 size={14} className="text-emerald-400" /> You are all caught up for today.</p>
          )}
          {counts.done > 0 && <p className="text-[12px] text-stone-400 mt-0.5">{counts.done} done today</p>}

          {batch.custIds.length > 1 && (
            <div className="mt-3 rounded-lg border border-sky-500/30 bg-sky-500/10 p-3">
              <div className="text-[13px] font-semibold text-white">{batch.custIds.length} customers just need a reminder</div>
              <div className="text-[12px] text-stone-300 mt-0.5"><Money m={batch.amount} /> to collect. Disputed and committed invoices are left out. You review the emails before anything is sent.</div>
              <button onClick={() => setSendIds(batch.invoiceIds)}
                className="mt-2 inline-flex items-center gap-1.5 h-8 px-3 rounded-md text-[12px] font-medium bg-primary text-white">
                <Send size={12} /> Review &amp; send all
              </button>
            </div>
          )}
        </div>

        <div className="p-4 border-b border-stone-800" aria-label="Coming up this week">
          <div className="text-[13px] font-semibold text-white">Coming up this week</div>
          <div className="text-[12px] text-stone-400">Click one to open the customer</div>
          {events.length === 0 ? (
            <p className="text-[12px] text-stone-400 mt-2">Nothing is scheduled for the next 7 days.</p>
          ) : (
            <>
              <ul className="mt-2 space-y-0.5">
                {visibleComing.map(r => {
                  if (r.type === "single") {
                    const e = r.event;
                    return (
                      <li key={`${e.custId}-${e.kind}-${e.date}`}>
                        <ComingButton e={e} today={today} onPick={() => setPicked(e.custId)} />
                      </li>
                    );
                  }
                  const open = openChaseDays.has(r.date);
                  return (
                    <li key={`chases-${r.date}`}>
                      <button
                        onClick={() => setOpenChaseDays(prev => { const n = new Set(prev); if (n.has(r.date)) n.delete(r.date); else n.add(r.date); return n; })}
                        aria-expanded={open}
                        className="w-full grid grid-cols-[58px_62px_1fr_auto] gap-2 items-center text-left px-1.5 py-1.5 rounded-md hover:bg-stone-900">
                        <span className="text-[12px] font-semibold text-stone-400">{dayLabel(r.date, today)}</span>
                        <span className={`text-[11px] font-semibold ${EVENT_META.chase.tone}`}>{EVENT_META.chase.tag}</span>
                        <span className="min-w-0">
                          <span className="block text-[13px] font-medium text-white">{r.events.length} customers to chase again</span>
                          <span className="block text-[12px] text-stone-400">{open ? "Click to hide them" : "Click to see who"}</span>
                        </span>
                        <span className="text-[13px] tabular-nums text-stone-200 whitespace-nowrap"><Money m={r.amount} /></span>
                      </button>
                      {open && (
                        <ul className="ml-4 border-l border-stone-800">
                          {r.events.map(e => (
                            <li key={`${e.custId}-${e.kind}-${e.date}`}>
                              <ComingButton e={e} today={today} onPick={() => setPicked(e.custId)} compact />
                            </li>
                          ))}
                        </ul>
                      )}
                    </li>
                  );
                })}
              </ul>
              {comingRows.length > COMING_VISIBLE && (
                <button onClick={() => setShowAllComing(v => !v)} className="mt-1 px-1.5 text-[12px] font-medium text-sky-400 hover:text-sky-300">
                  {showAllComing ? "Show fewer" : `Show all ${comingRows.length}`}
                </button>
              )}
            </>
          )}
        </div>

        {sections.map(sec => {
          const list = customers.filter(c => c.section === sec);
          if (list.length === 0) return null;
          return (
            <section key={sec}>
              <div className="px-4 pt-3 pb-1">
                <div className="text-[12px] font-semibold text-stone-300 uppercase tracking-wider">{SECTION_META[sec].title} <span className="text-stone-500">{list.length}</span></div>
                <div className="text-[11px] text-stone-500">{SECTION_META[sec].hint}</div>
              </div>
              {list.map(c => <QueueItem key={c.custId} c={c} active={selected?.custId === c.custId} onPick={() => setPicked(c.custId)} today={today} />)}
            </section>
          );
        })}
      </aside>

      <main className="flex-1 min-w-0 overflow-y-auto">
        {selected && <CustomerPanel key={selected.custId} c={selected} today={today} onSend={ids => setSendIds(ids)} />}
      </main>

      {sendIds && sendRows.length > 0 && (
        <SendInvoicesModal
          rows={sendRows}
          ccy={sendRows[0]?.inv.currency ?? "USD"}
          orgName={orgName}
          logoUrl={orgLogoUrl}
          onClose={() => setSendIds(null)}
          onSent={() => { setSendIds(null); refresh(); }}
          toast={toast}
        />
      )}
    </div>
  );
}

function ComingButton({ e, today, onPick, compact }: { e: ComingEvent; today: string; onPick: () => void; compact?: boolean }) {
  return (
    <button onClick={onPick} className="w-full grid grid-cols-[58px_62px_1fr_auto] gap-2 items-center text-left px-1.5 py-1.5 rounded-md hover:bg-stone-900">
      <span className="text-[12px] font-semibold text-stone-400">{compact ? "" : dayLabel(e.date, today)}</span>
      <span className={`text-[11px] font-semibold ${EVENT_META[e.kind].tone}`}>{compact ? "" : EVENT_META[e.kind].tag}</span>
      <span className="min-w-0">
        <span className="block text-[13px] font-medium text-white truncate">{e.name}</span>
        {!compact && <span className="block text-[12px] text-stone-400">{EVENT_META[e.kind].text(e)}</span>}
      </span>
      <span className="text-[13px] tabular-nums text-stone-200 whitespace-nowrap"><Money m={e.amount} /></span>
    </button>
  );
}

function QueueItem({ c, active, onPick, today }: { c: WorkspaceCustomer; active: boolean; onPick: () => void; today: string }) {
  const Icon = c.section === "done" ? CheckCircle2 : c.section === "wait" ? Clock : c.section === "idle" ? Moon : Inbox;
  const blocked = blockedParts(c.ci);
  const hasColl = sumMoney(c.ci.coll) > 0;
  return (
    <button onClick={onPick} aria-current={active ? "true" : undefined}
      className={`w-full text-left px-4 py-2.5 border-l-2 transition-colors ${active ? "border-emerald-500 bg-stone-900" : "border-transparent hover:bg-stone-900/60"}`}>
      <div className="flex items-center gap-2">
        <Icon size={13} className="text-stone-400 flex-shrink-0" />
        <span className="text-[15px] font-semibold text-white truncate">{c.name}</span>
        <span className="ml-auto text-[13px] tabular-nums text-stone-300 whitespace-nowrap"><Money m={c.total} /></span>
      </div>
      <div className="text-[13px] text-stone-400 mt-0.5 pl-[21px]">
        {c.section === "now" ? c.top.label + (c.top.detail ? ` · ${c.top.detail}` : "") : c.wake ? (c.wake.date ? `Back ${formatDateShort(c.wake.date)}${c.wake.date === today ? " (today)" : ""}` : c.wake.why) : c.top.label}
      </div>
      {(hasColl || blocked.length > 0) && (
        <div className="text-[12px] mt-0.5 pl-[21px] flex flex-wrap gap-x-2">
          {hasColl && <span className="text-emerald-400"><span className="font-semibold tabular-nums"><Money m={c.ci.coll} /></span> to collect</span>}
          {blocked.length > 0 && <span className="text-amber-400" title="Chasing this would not help right now">{blocked.join(" · ")}</span>}
        </div>
      )}
      {c.wake?.pct != null && c.section !== "now" && (
        <div className="mt-1.5 ml-[21px] h-1 rounded-full bg-stone-800 overflow-hidden" aria-hidden="true">
          <div className="h-full bg-emerald-500" style={{ width: `${c.wake.pct}%` }} />
        </div>
      )}
    </button>
  );
}

function CustomerPanel({ c, today, onSend }: { c: WorkspaceCustomer; today: string; onSend: (ids: string[]) => void }) {
  const blocked = blockedParts(c.ci);
  const sendable = c.items.filter(i => c.ci.collectIds.includes(i.inv.id) && i.inv.email).map(i => i.inv.id);
  const leftOut = c.items.filter(i => i.inv.hasOpenDispute || i.inv.stageLabel === "Disputed").map(i => i.inv.invoiceNumber || "invoice");
  const canSend = c.section === "now" && (c.top.type === "email" || c.top.type === "call") && sendable.length > 0;
  // The list below lets a person send for ANY invoice with an email address.
  // What can be collected starts ticked; blocked or not-due invoices start
  // unticked and say why, so including one is a deliberate choice.
  const [ticked, setTicked] = useState<Set<string>>(() => new Set(sendable));
  const chosen = c.items.filter(i => ticked.has(i.inv.id) && i.inv.email);
  const chosenBlocked = chosen.filter(i => !c.ci.collectIds.includes(i.inv.id)).length;
  const toggle = (id: string) => setTicked(prev => { const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  return (
    <div className="p-6 max-w-3xl">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="text-[20px] font-semibold text-white tracking-tight">{c.name}</h2>
          <p className="text-[13px] text-stone-400 mt-0.5"><Money m={c.total} /> open · {c.items.length} invoice{c.items.length === 1 ? "" : "s"}</p>
        </div>
        <Link href={`/customers/${c.custId}`} className="inline-flex items-center gap-1 h-8 px-3 rounded-md text-[12px] font-medium bg-stone-800 ring-1 ring-stone-700 text-stone-200 hover:text-white">
          Open customer <ChevronRight size={12} />
        </Link>
      </div>

      <div className="mt-4 grid grid-cols-2 gap-3">
        <div className="rounded-lg border border-stone-800 bg-stone-900 p-3" title="Overdue, not disputed, not committed, not with a colleague">
          <div className="text-[12px] text-stone-400">You can collect</div>
          <div className={`text-[18px] font-semibold tabular-nums ${sumMoney(c.ci.coll) > 0 ? "text-emerald-400" : "text-stone-500"}`}><Money m={c.ci.coll} /></div>
        </div>
        <div className="rounded-lg border border-stone-800 bg-stone-900 p-3" title="Chasing this now would not help">
          <div className="text-[12px] text-stone-400">Blocked</div>
          <div className={`text-[18px] font-semibold tabular-nums ${sumMoney(c.ci.blocked) > 0 ? "text-amber-400" : "text-stone-500"}`}><Money m={c.ci.blocked} /></div>
          {blocked.length > 0 && <div className="text-[12px] text-amber-400/90 mt-0.5">{blocked.join(" · ")}</div>}
        </div>
      </div>

      <div className="mt-4 rounded-lg border border-stone-800 bg-stone-900 p-4">
        {c.section === "now" ? (
          <>
            <div className="text-[12px] uppercase tracking-wider text-stone-400">Do this next</div>
            <div className="text-[18px] font-semibold text-white mt-0.5">{c.top.label}{c.top.detail ? <span className="text-stone-400 font-normal"> · {c.top.detail}</span> : null}</div>
            {leftOut.length > 0 && (c.top.type === "email" || c.top.type === "call") && (
              <p className="text-[12px] text-amber-400 mt-1">{leftOut.join(", ")} {leftOut.length === 1 ? "is" : "are"} disputed, so {leftOut.length === 1 ? "it is" : "they are"} left out of any email.</p>
            )}
            <div className="mt-3 flex flex-wrap gap-2">
              {canSend && (
                <button onClick={() => onSend(sendable)} className="inline-flex items-center gap-1.5 h-8 px-3 rounded-md text-[12px] font-medium bg-primary text-white">
                  <Send size={12} /> Review &amp; send email
                </button>
              )}
              <Link href={`/customers/${c.custId}`} className="inline-flex items-center gap-1 h-8 px-3 rounded-md text-[12px] font-medium bg-stone-800 ring-1 ring-stone-700 text-stone-200 hover:text-white">
                {c.top.type === "call" ? "Log the call" : c.top.type === "reply" ? "Open the conversation" : "Open customer"} <ChevronRight size={12} />
              </Link>
            </div>
            {!canSend && (c.top.type === "email" || c.top.type === "call") && (
              <p className="text-[12px] text-stone-400 mt-2">No collectable invoice here has an email address. Open the customer to add one.</p>
            )}
          </>
        ) : (
          <>
            <div className="text-[12px] uppercase tracking-wider text-stone-400">{c.section === "done" ? "Done for today" : "Nothing to do right now"}</div>
            <div className="text-[15px] font-semibold text-white mt-0.5">
              {c.wake?.date ? `Back ${formatDateShort(c.wake.date)}${c.wake.date === today ? " (today)" : ""}` : c.wake?.why ?? c.top.label}
            </div>
            {c.wake?.date && <p className="text-[13px] text-stone-400 mt-1">{c.wake.why}</p>}
          </>
        )}
      </div>

      <div className="mt-6 mb-2 flex items-center justify-between gap-3">
        <h3 className="text-[12px] font-semibold text-stone-300 uppercase tracking-wider">Invoices</h3>
        <button onClick={() => onSend(chosen.map(i => i.inv.id))} disabled={chosen.length === 0}
          className="inline-flex items-center gap-1.5 h-8 px-3 rounded-md text-[12px] font-medium bg-stone-800 ring-1 ring-stone-700 text-stone-200 hover:text-white disabled:opacity-40 disabled:cursor-not-allowed">
          <Send size={12} /> {chosen.length === 0 ? "Tick invoices to send" : `Review & send ${chosen.length} selected`}
        </button>
      </div>
      {chosenBlocked > 0 && (
        <p className="text-[12px] text-amber-400 mb-2">{chosenBlocked} ticked invoice{chosenBlocked === 1 ? " is" : "s are"} disputed, committed, held, not due or with a colleague, and will be in the email. You review it before anything is sent.</p>
      )}
      <ul className="divide-y divide-stone-800 rounded-lg border border-stone-800">
        {c.items.map(({ inv, action }) => {
          const cls = classifyInvoice(inv, today);
          const recent = inv.daysSinceChase != null && inv.daysSinceChase < 7
            ? (inv.daysSinceChase === 0 ? "Chased today" : `Chased ${inv.daysSinceChase}d ago`) : null;
          const tag = !inv.email ? "No email" : CLASS_LABEL[cls] ?? (cls === "notdue" ? "Not due yet" : null);
          return (
            <li key={inv.id} className="flex items-center gap-3 px-4 py-2.5">
              <input type="checkbox" checked={ticked.has(inv.id) && !!inv.email} disabled={!inv.email}
                onChange={() => toggle(inv.id)} aria-label={`Include ${inv.invoiceNumber || "invoice"} in the email`}
                className="accent-emerald-500 flex-shrink-0" />
              <div className="min-w-0 flex-1">
                <Link href={`/invoices/${inv.id}`} className="text-[13px] font-medium text-white hover:underline">{inv.invoiceNumber || "Invoice"}</Link>
                <div className="text-[12px] text-stone-400 truncate">
                  {inv.projName ? `${inv.projName} · ` : ""}{inv.days > 0 ? `${inv.days} days over` : inv.dueDate ? `Due ${formatDateShort(inv.dueDate)}` : "Not due"} · {inv.stageLabel}
                </div>
              </div>
              {recent && <span className="text-[11px] font-semibold text-sky-400 whitespace-nowrap">{recent}</span>}
              {tag && <span className="text-[11px] font-semibold text-amber-400 whitespace-nowrap">{tag}</span>}
              <div className="text-[12px] text-stone-300 whitespace-nowrap">{action.type === "none" && action.label === "—" ? "No action" : action.label}</div>
              <div className="text-[13px] tabular-nums text-white whitespace-nowrap">{fmt.money(inv.bal, inv.currency)}</div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
