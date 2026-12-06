"use client";

/**
 * Customer Inbox: every customer as a conversation. The left list says who
 * needs a person, the middle is everything said both ways, the right is what to
 * do about it. It adds a way to see and act on correspondence; it replaces
 * nothing. Sending goes through the same review window as the Board, so one
 * email per customer entity, its own reference number and CC the rep all apply.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Search } from "lucide-react";
import { useData } from "@/components/data-provider";
import { daysOverdue, fmt, isWithinAsAt, localToday } from "@/lib/format";
import { DEFAULT_STAGES, resolveStageLabel, type Stage } from "@/lib/stages";
import type { BoardRow } from "@/components/board-list";
import { useSendInvoices } from "@/components/send-invoices/use-send-invoices";
import { SendInline } from "@/components/send-invoices/send-panel";
import { toWorkspaceInvoices } from "@/components/board-workspace";
import { Drawer, DrawerFooter } from "@/components/form-kit";
import { buildWorkspace, type WorkspaceCustomer } from "@/lib/workspace-queue";
import { buildThreads, forProject, searchThread, summarise, type ThreadItem } from "@/lib/conversation-thread";
import { ThreadPane, type Mode } from "./thread";
import { DetailsPanel } from "./details";

// Same rule the Board uses for what is still owed.
function openBal(inv: any): number {
  if (inv.qboBalance != null) return Number(inv.qboBalance);
  if (inv.xeroBalance != null) return Math.max(0, Number(inv.xeroBalance));
  return Math.max(0, Number(inv.total || 0) - Number(inv.paid || 0));
}

const OUTCOMES = [
  { id: "pay", title: "Customer will pay", hint: "The query is answered and they have agreed to pay.", status: "Resolved", outcome: "Customer agreed to pay" },
  { id: "credit", title: "Credit note issued", hint: "We agree with them. A credit note reduces what they owe.", status: "Resolved", outcome: "Credit issued" },
  { id: "reissue", title: "Invoice corrected and reissued", hint: "The invoice was wrong. A corrected one replaces it.", status: "Resolved", outcome: "Invoice corrected" },
  { id: "stands", title: "Invoice stands as it is", hint: "The customer was mistaken. Payment is due in full.", status: "Rejected", outcome: "Rejected" },
];

const hueOf = (s: string) => { let h = 0; for (const ch of s) h = (h * 31 + ch.charCodeAt(0)) % 360; return h; };
const initials = (n: string) => n.split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]?.toUpperCase()).join("") || "?";
type Tab = "me" | "waiting" | "all";

export function CustomerInbox() {
  const { loaded, invoices, customers, contacts, projects, reps, communications, orgSettings, refresh, toast } = useData() as any;
  const today = localToday();
  const [resp, setResp] = useState<{ disputes: any[]; promises: any[] }>({ disputes: [], promises: [] });
  const loadResp = useCallback(async () => {
    try { const r = await fetch("/api/responses"); if (r.ok) { const d = await r.json(); setResp({ disputes: d.disputes ?? [], promises: d.promises ?? [] }); } } catch { /* the thread still shows emails and notes */ }
  }, []);
  useEffect(() => { loadResp(); }, [loadResp]);

  const stages: Stage[] = orgSettings?.stages?.length ? orgSettings.stages : DEFAULT_STAGES;
  const closedLabel = stages.find(s => s.isClosed)?.label ?? "Closed";

  const lastSentByInv = useMemo(() => {
    const m: Record<string, string> = {};
    (communications ?? []).forEach((c: any) => {
      if (!c.invoiceId || c.direction !== "Outbound" || (c.channel !== "Email" && c.channel !== "Chase")) return;
      const t = c.sentAt ?? c.createdAt;
      if (t && (!m[c.invoiceId] || new Date(t) > new Date(m[c.invoiceId]))) m[c.invoiceId] = t;
    });
    return m;
  }, [communications]);

  const rows = useMemo<BoardRow[]>(() => {
    const out: BoardRow[] = [];
    (invoices ?? []).forEach((i: any) => {
      if (i.paymentStatus === "Paid" || i.paymentStatus === "Written Off" || i.txnType === "CreditMemo") return;
      const stageLabel = resolveStageLabel(i.collectionStage, stages);
      if (stageLabel === closedLabel || !isWithinAsAt(i.invoiceDate, today)) return;
      const bal = openBal(i); if (bal <= 0) return;
      const cust = (customers ?? []).find((c: any) => c.id === i.customerId);
      const proj = (projects ?? []).find((p: any) => p.id === i.projectId);
      const rep = (reps ?? []).find((r: any) => r.id === (proj?.repId ?? cust?.repId));
      out.push({
        inv: i, custId: i.customerId, custName: cust?.name ?? "—", projName: proj?.name ?? null, regionName: null,
        repName: rep?.name ?? null, repEmail: rep?.email ?? null, stageLabel, bal, days: daysOverdue(i.dueDate),
        email: i.billingEmail || cust?.email || null, lastSent: lastSentByInv[i.id] ?? null, lastRef: null,
      });
    });
    return out;
  }, [invoices, customers, projects, reps, stages, closedLabel, today, lastSentByInv]);

  const ws = useMemo(() => buildWorkspace(toWorkspaceInvoices(rows, communications ?? []), today), [rows, communications, today]);
  const threads = useMemo(() => buildThreads({
    invoices: (invoices ?? []).map((i: any) => ({ id: i.id, customerId: i.customerId, invoiceNumber: i.invoiceNumber ?? "", projectId: i.projectId ?? null })),
    comms: communications ?? [], disputes: resp.disputes, promises: resp.promises,
  }), [invoices, communications, resp]);

  const convs = useMemo(() => ws.map(c => {
    const sum = summarise(c.custId, threads.get(c.custId) ?? []);
    return { c, sum, needs: c.section === "now" || sum.awaiting > 0 };
  }).sort((a, b) => b.sum.awaiting - a.sum.awaiting), [ws, threads]);

  const [tab, setTab] = useState<Tab>("me");
  const [q, setQ] = useState("");
  const query = q.trim().toLowerCase();
  const visible = useMemo(() => convs.filter(x => {
    if (tab === "me" && !x.needs) return false;
    if (tab === "waiting" && x.needs) return false;
    if (!query) return true;
    return x.c.name.toLowerCase().includes(query) || x.c.items.some(i => (i.inv.invoiceNumber || "").toLowerCase().includes(query) || (i.inv.projName || "").toLowerCase().includes(query))
      || !!searchThread(threads.get(x.c.custId) ?? [], query);
  }), [convs, tab, query, threads]);
  const counts = { me: convs.filter(x => x.needs).length, waiting: convs.filter(x => !x.needs).length, all: convs.length };

  const [sel, setSel] = useState<string | null>(null);
  const [pane, setPane] = useState<"list" | "thread" | "details">("list");
  // Email History links here with ?customer=<id> to open that conversation.
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get("customer");
    if (id) { setSel(id); setTab("all"); setPane("thread"); }
  }, []);
  const current = convs.find(x => x.c.custId === sel) ?? visible[0] ?? null;
  const cust: WorkspaceCustomer | null = current?.c ?? null;

  const [project, setProject] = useState("all");
  const [mode, setMode] = useState<Mode>("email");
  const [draft, setDraft] = useState("");
  const [quote, setQuote] = useState<ThreadItem | null>(null);
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const [flashId, setFlashId] = useState<string | null>(null);
  const [resolving, setResolving] = useState<ThreadItem | null>(null);
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const custId = cust?.custId ?? null;

  // A different customer starts clean: what they can be chased for is ticked,
  // and a half-written message never follows you to someone else.
  useEffect(() => {
    if (!cust) return;
    setTicked(new Set(cust.items.filter(i => cust.ci.collectIds.includes(i.inv.id) && i.inv.email).map(i => i.inv.id)));
    setProject("all"); setDraft(""); setQuote(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [custId]);

  const items = useMemo(() => forProject(threads.get(custId ?? "") ?? [], project), [threads, custId, project]);
  const projectOptions = useMemo(() => {
    const seen = new Map<string, string>();
    rows.filter(r => r.custId === custId).forEach(r => { if (r.inv.projectId && r.projName) seen.set(r.inv.projectId, r.projName); });
    return [...seen.entries()].map(([id, name]) => ({ id, name }));
  }, [rows, custId]);
  const customerContacts = useMemo(() => (contacts ?? []).filter((c: any) => c.customerId === custId), [contacts, custId]);
  const record = useMemo(() => {
    const mine = new Set((invoices ?? []).filter((i: any) => i.customerId === custId).map((i: any) => i.id));
    const p = resp.promises.filter((x: any) => mine.has(x.invoiceId));
    return { kept: p.filter((x: any) => x.status === "Met").length, broken: p.filter((x: any) => x.status === "Broken" || x.isBroken).length, active: p.filter((x: any) => x.status === "Active" && !x.isBroken).length };
  }, [resp, invoices, custId]);

  const tickedItems = cust ? cust.items.filter(i => ticked.has(i.inv.id)) : [];
  const rowById = useMemo(() => new Map(rows.map(r => [r.inv.id as string, r])), [rows]);

  // What the email will carry: the invoices ticked on the right, or, with
  // nothing ticked, the ones that can be collected. The send controls above the
  // message are the same ones the Board's drawer offers (one shared hook).
  const sendRows = useMemo<BoardRow[]>(() => {
    if (!cust) return [];
    let ids = cust.items.filter(i => ticked.has(i.inv.id) && i.inv.email).map(i => i.inv.id);
    if (!ids.length) ids = cust.items.filter(i => cust.ci.collectIds.includes(i.inv.id) && i.inv.email).map(i => i.inv.id);
    return ids.map(id => rowById.get(id)).filter((r): r is BoardRow => !!r);
  }, [cust, ticked, rowById]);
  const body = draft + (quote ? `\n\n---\n${quote.who} wrote:\n${quote.body.split("\n").map(l => `> ${l}`).join("\n")}` : "");
  const send = useSendInvoices({
    rows: sendRows, toast, initialBody: body,
    onSent: () => { setDraft(""); setQuote(null); refresh(); loadResp(); },
  });
  const setSendBody = send.setBody;
  useEffect(() => { setSendBody(body); }, [body, setSendBody]);

  // A dispute left Open on an invoice that has since been paid asks nothing of
  // anyone, yet it still counts as "needs attention" everywhere. These customers
  // have no open invoice, so they are not in the list; this is how they get closed.
  const stale = useMemo(() => {
    const byId = new Map<string, any>((invoices ?? []).map((i: any) => [i.id, i]));
    return resp.disputes
      .filter((d: any) => d.status === "Open" || d.status === "Under Review")
      .map((d: any) => ({ d, inv: byId.get(d.invoiceId) }))
      .filter((x: any) => x.inv && (x.inv.paymentStatus === "Paid" || openBal(x.inv) <= 0));
  }, [resp, invoices]);
  const [staleOpen, setStaleOpen] = useState(false);
  async function closeStale() {
    await run(async () => {
      await Promise.all(stale.map((x: any) => post(`/api/disputes/${x.d.id}`, "PATCH", { status: "Resolved", outcome: "Invoice paid", resolution: "The invoice was paid in full. Closed from the Customer Inbox." })));
      setStaleOpen(false);
    }, `Closed ${stale.length} dispute${stale.length === 1 ? "" : "s"} on paid invoices.`);
  }

  function open(id: string) { setSel(id); setPane("thread"); }
  function flash(id: string) {
    setFlashId(id); setPane(p => (p === "thread" ? "details" : p));
    setTimeout(() => document.getElementById(`inbox-inv-${id}`)?.scrollIntoView({ block: "nearest" }), 50);
    setTimeout(() => setFlashId(null), 1600);
  }
  function sendEmail() {
    if (!draft.trim()) return;
    if (!sendRows.length) { toast?.("There is nothing here with an email address to send.", "error"); return; }
    send.send();
  }
  async function post(url: string, method: string, body: any): Promise<boolean> {
    const r = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    if (!r.ok) { const e = await r.json().catch(() => ({})); throw new Error(e?.error || "Could not save"); }
    return true;
  }
  async function run(fn: () => Promise<void>, done: string) {
    setBusy(true);
    try { await fn(); await Promise.all([refresh(), loadResp()]); toast?.(done); }
    catch (e: any) { toast?.(e?.message || "Could not save", "error"); }
    finally { setBusy(false); }
  }
  const addNote = (text: string) => run(async () => { await post("/api/communications", "POST", { customerId: custId, direction: "Outbound", channel: "Note", subject: "Internal note", body: text }); setDraft(""); }, "Note added.");
  const addCall = (outcome: string, text: string) => run(async () => { await post("/api/communications", "POST", { customerId: custId, direction: "Outbound", channel: "Phone", subject: "Phone call", body: `${outcome}. ${text}` }); setDraft(""); }, "Call saved.");
  const addCommit = (date: string, text: string) => run(async () => {
    await Promise.all(tickedItems.map(i => post(`/api/invoices/${i.inv.id}/promises`, "POST", { promiseDate: date, note: text || undefined })));
    setDraft("");
  }, `Commitment recorded on ${tickedItems.length} invoice${tickedItems.length === 1 ? "" : "s"}.`);
  const acknowledge = (it: ThreadItem) => run(async () => { await Promise.all((it.recordIds ?? []).map(id => post(`/api/disputes/${id}`, "PATCH", { status: "Under Review" }))); }, "Marked as under review.");

  const [outcomeId, setOutcomeId] = useState("pay");
  const [outcomeNote, setOutcomeNote] = useState("");
  async function confirmResolve() {
    if (!resolving) return;
    const o = OUTCOMES.find(x => x.id === outcomeId) ?? OUTCOMES[0];
    await run(async () => {
      await Promise.all((resolving.recordIds ?? []).map(id => post(`/api/disputes/${id}`, "PATCH", { status: o.status, outcome: o.outcome, resolution: [o.id === "stands" ? "Invoice stands as issued." : "", outcomeNote.trim()].filter(Boolean).join(" ") || undefined })));
      setResolving(null); setOutcomeNote(""); setOutcomeId("pay");
    }, "Dispute closed.");
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = (e.target as HTMLElement)?.tagName?.toLowerCase();
      if (t === "input" || t === "textarea" || t === "select" || e.ctrlKey || e.metaKey || e.altKey || resolving) return;
      const i = visible.findIndex(x => x.c.custId === custId);
      if (e.key === "j" && visible.length) open(visible[Math.min(visible.length - 1, i + 1)].c.custId);
      else if (e.key === "k" && visible.length) open(visible[Math.max(0, i - 1)].c.custId);
      else if (e.key === "e") { e.preventDefault(); setMode("email"); setPane("thread"); setTimeout(() => inputRef.current?.focus(), 0); }
      else if (e.key === "n") { e.preventDefault(); setMode("note"); setPane("thread"); setTimeout(() => inputRef.current?.focus(), 0); }
      else if (e.key === "/") { e.preventDefault(); document.getElementById("inbox-search")?.focus(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  if (!loaded) return <div className="flex-1 flex items-center justify-center text-[13px] text-stone-400">Loading…</div>;


  return (
    <div className="flex flex-col h-[calc(100vh-44px)]">
      <div className="px-6 py-4 border-b border-stone-800 bg-stone-950 flex-shrink-0">
        <h1 className="text-[20px] font-semibold text-white tracking-tight">Customer Inbox</h1>
        <p className="text-[13px] text-stone-400 mt-0.5">Everything said to and by a customer, in one place.</p>
      </div>
      <div className="flex-1 min-h-0 flex">
        <aside className={`${pane === "list" ? "flex" : "hidden"} lg:flex w-full lg:w-[340px] flex-shrink-0 flex-col border-r border-stone-800 min-h-0`} aria-label="Customers">
          <div className="p-3 grid gap-2 border-b border-stone-800">
            <label className="relative">
              <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-stone-500" />
              <input id="inbox-search" value={q} onChange={e => setQ(e.target.value)} placeholder="Search customers, invoices or messages" aria-label="Search customers, invoices or messages"
                className="w-full h-8 rounded-md bg-stone-900 ring-1 ring-stone-700 pl-8 pr-2 text-[12px] text-white placeholder:text-stone-500" />
            </label>
            <div className="flex gap-1" role="group" aria-label="Show">
              {([["me", "Needs me"], ["waiting", "Waiting"], ["all", "All"]] as [Tab, string][]).map(([k, l]) => (
                <button key={k} onClick={() => setTab(k)} aria-pressed={tab === k}
                  className={`flex-1 h-7 rounded-md text-[12px] font-medium ${tab === k ? "bg-stone-800 text-white" : "text-stone-400 hover:text-stone-200"}`}>{l} <span className="opacity-70 tabular-nums">{counts[k]}</span></button>
              ))}
            </div>
          </div>
          {stale.length > 0 && (
            <div className="px-3 py-2 border-b border-stone-800 text-[12px] text-amber-400 flex items-center justify-between gap-2">
              <span>{stale.length} dispute{stale.length === 1 ? " is" : "s are"} still open on invoices that are already paid.</span>
              <button onClick={() => setStaleOpen(true)} className="underline font-medium flex-shrink-0">Review</button>
            </div>
          )}
          <div className="flex-1 overflow-y-auto">
            {visible.length === 0 ? (
              <div className="p-8 text-center text-[13px] text-stone-400"><div className="text-white font-semibold">{tab === "me" && !query ? "You are all caught up" : "Nothing here"}</div>{tab === "me" && !query ? "Nothing is waiting for you." : "No customers match."}</div>
            ) : visible.map(({ c, sum }) => {
              const hit = query ? searchThread(threads.get(c.custId) ?? [], query) : null;
              const active = c.custId === custId;
              const wake = c.section !== "now" && sum.awaiting === 0 && c.wake?.date ? `Back ${c.wake.date}` : null;
              return (
                <button key={c.custId} onClick={() => open(c.custId)} aria-current={active ? "true" : undefined}
                  className={`w-full text-left grid grid-cols-[40px_1fr_auto] gap-x-2.5 px-3 py-2.5 border-l-[3px] ${active ? "border-emerald-500 bg-stone-900" : "border-transparent hover:bg-stone-900/60"}`}>
                  <span className="row-span-2 w-10 h-10 rounded-full grid place-items-center text-[13px] font-semibold text-white" style={{ background: `hsl(${hueOf(c.name)} 38% 38%)` }}>{initials(c.name)}</span>
                  <span className="text-[13px] font-semibold text-white truncate">{c.name}</span>
                  <span className="text-[12px] text-stone-400">{sum.lastAt ? fmt.relative(sum.lastAt) : ""}</span>
                  <span className={`text-[13px] truncate ${sum.awaiting ? "text-white font-medium" : "text-stone-400"}`}>
                    {hit ? <>…{hit.before}<mark className="bg-amber-500/30 text-white rounded-sm">{hit.hit}</mark>{hit.after}</> : (wake ?? (sum.preview || c.top.label))}
                  </span>
                  <span className="justify-self-end">{sum.awaiting > 0 && <span className="min-w-5 h-5 px-1.5 rounded-full bg-primary text-white text-[12px] font-semibold grid place-items-center" aria-label={`${sum.awaiting} waiting for a reply`}>{sum.awaiting}</span>}</span>
                </button>
              );
            })}
          </div>
          <div className="px-3 py-2 border-t border-stone-800 text-[11px] text-stone-500 hidden lg:block">j k move · e email · n note · / search · Ctrl+Enter send</div>
        </aside>

        <main className={`${pane === "thread" ? "flex" : "hidden"} lg:flex flex-1 min-w-0 min-h-0 border-r border-stone-800`}>
          {cust ? (
            <ThreadPane
              name={cust.name}
              sub={`${cust.items.length} open invoice${cust.items.length === 1 ? "" : "s"} · ${customerContacts.length} contact${customerContacts.length === 1 ? "" : "s"}`}
              items={items} projects={projectOptions} project={project} onProject={setProject}
              mode={mode} onMode={setMode} draft={draft} onDraft={setDraft} quote={quote}
              onQuote={it => { setQuote(it); if (it) { setMode("email"); setTimeout(() => inputRef.current?.focus(), 0); } }}
              tickedNumbers={tickedItems.map(i => i.inv.invoiceNumber).filter(Boolean)}
              onFlash={flash} onSendEmail={sendEmail} onNote={addNote} onCall={addCall} onCommit={addCommit}
              sendControls={<SendInline s={send} />}
              sendLabel={send.sending ? (send.multiGroup ? `Sending ${send.sentCount} of ${send.totalToSend || send.sendable.length}…` : "Sending…") : send.multiGroup ? `Send ${send.sendable.length} emails` : "Send email"}
              sendHint={tickedItems.length ? `Includes ${tickedItems.length} ticked invoice${tickedItems.length === 1 ? "" : "s"} and the options above.` : sendRows.length ? `Nothing ticked, so this includes the ${sendRows.length} you can collect.` : "Tick invoices on the right to include them."}
              onAck={acknowledge} onResolve={it => setResolving(it)}
              busy={busy || send.sending} onBack={() => setPane("list")} onDetails={() => setPane("details")} inputRef={inputRef}
            />
          ) : <div className="flex-1 grid place-items-center text-[13px] text-stone-400">No open invoices to show.</div>}
        </main>

        <aside className={`${pane === "details" ? "block" : "hidden"} xl:block w-full xl:w-[320px] flex-shrink-0 overflow-y-auto`} aria-label="Details">
          {cust && (
            <DetailsPanel c={cust} today={today} ticked={ticked} flashId={flashId}
              onToggle={id => setTicked(prev => { const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n; })}
              contacts={customerContacts} record={record}
              onWriteEmail={() => { setMode("email"); setPane("thread"); setTimeout(() => inputRef.current?.focus(), 0); }}
              onBack={() => setPane("thread")} />
          )}
        </aside>
      </div>

      {staleOpen && (
        <Drawer title="Disputes on paid invoices" subtitle={`${stale.length} still open`} onClose={() => setStaleOpen(false)}
          footer={<DrawerFooter saving={busy} onClose={() => setStaleOpen(false)} onSave={closeStale} saveLabel={`Close ${stale.length}`} />}>
          <p className="text-[13px] text-stone-400 mb-3">Each invoice below has been paid in full, so there is nothing left to resolve. Closing records the outcome as &ldquo;Invoice paid&rdquo; and removes them from Needs attention.</p>
          <ul className="divide-y divide-stone-800 rounded-lg border border-stone-800">
            {stale.map(({ d, inv }: any) => (
              <li key={d.id} className="px-3 py-2.5">
                <div className="text-[13px] font-medium text-white">#{inv.invoiceNumber} · {d.customerName}</div>
                <div className="text-[12px] text-stone-400">{d.category}{d.reason ? ` · ${d.reason}` : ""} · {fmt.money(inv.total, inv.currency)} paid</div>
              </li>
            ))}
          </ul>
        </Drawer>
      )}

      {resolving && (
        <Drawer title="How did it end?" subtitle={`${resolving.invoiceIds.length} invoice${resolving.invoiceIds.length === 1 ? "" : "s"} · ${resolving.category}`} onClose={() => setResolving(null)}
          footer={<DrawerFooter saving={busy} onClose={() => setResolving(null)} onSave={confirmResolve} saveLabel="Close the dispute" />}>
          <p className="text-[13px] text-stone-400 mb-3">This is recorded on each invoice, so the next person can see what happened.</p>
          <div className="grid gap-2" role="radiogroup" aria-label="Outcome">
            {OUTCOMES.map(o => (
              <label key={o.id} className={`flex gap-3 items-start rounded-md border px-3 py-2.5 cursor-pointer ${outcomeId === o.id ? "border-emerald-500 bg-stone-800" : "border-stone-700 bg-stone-900"}`}>
                <input type="radio" name="outcome" className="mt-1 accent-emerald-500" checked={outcomeId === o.id} onChange={() => setOutcomeId(o.id)} />
                <span><span className="block text-[13px] font-medium text-white">{o.title}</span><span className="block text-[12px] text-stone-400">{o.hint}</span></span>
              </label>
            ))}
          </div>
          <label className="block mt-4 text-[12px] text-stone-400" htmlFor="outcome-note">Note (optional)</label>
          <textarea id="outcome-note" value={outcomeNote} onChange={e => setOutcomeNote(e.target.value)} rows={3}
            className="w-full mt-1 rounded-md bg-stone-950 ring-1 ring-stone-700 px-3 py-2 text-[13px] text-white" placeholder="Anything the next person should know" />
        </Drawer>
      )}
    </div>
  );
}
