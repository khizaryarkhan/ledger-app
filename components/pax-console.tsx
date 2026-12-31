"use client";

// PAX Console: a chat with your books, using your own AI model. Everything it
// reads, it reads as you — the same permissions as the rest of the app.
// A change is only ever a card the model proposes and you apply.

import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronRight, Download, Loader2, MessageSquarePlus, Send, Settings2, Trash2, Database, X } from "lucide-react";
import { useData } from "@/components/data-provider";
import { PaxActionCard } from "@/components/pax-action-card";
import { PaxMarkdown } from "@/components/pax-markdown";
import { PaxModelSettings } from "@/components/pax-model-settings";
import { PaxOrgControls } from "@/components/pax-org-controls";
import { SaveReportCard, SavedReportsPanel, type ReportOffer } from "@/components/pax-saved-reports";
import { hasModule, type ModuleKey } from "@/lib/modules";
import { AnswerFeedback } from "@/components/pax/feedback";
import { PaxReport } from "@/components/pax/report-card";
import { describeReport } from "@/lib/pax/dyeing/catalog";
import type { MessageOffer } from "@/lib/pax/dyeing/message-tool";
import { AlertsPanel, OfferCard } from "@/components/pax/messages";
import { localToday } from "@/lib/format";
import { toolLabel, type UiBlock } from "@/lib/pax/ui-shape";
import { providerById } from "@/lib/pax/providers";
import type { PublicModel } from "@/lib/pax/keys";
import type { PublicBuiltIn } from "@/lib/pax/default-model";

type Convo = { id: string; title: string; updatedAt: string };
// A report offer is client-only: it is built from the answer just given and is not kept in the conversation.
type Shown = UiBlock | { kind: "error"; text: string } | ({ kind: "report" } & ReportOffer) | { kind: "message"; offer: MessageOffer };

const IDEAS: { area: string; module: ModuleKey; prompts: string[] }[] = [
  { area: "Dyeing: production", module: "customer_stock", prompts: ["Which lots are at risk of missing delivery this week, and why?", "Which machines have room this week?", "What is ready to deliver, and what is held back?"] },
  { area: "Dyeing: quality and lab", module: "customer_stock", prompts: ["Show this month's re-dyeing by colour and machine, with cost impact", "Right first time by month this year, as a trend", "Which samples are waiting for the customer?"] },
  { area: "Dyeing: chemicals and costs", module: "customer_stock", prompts: ["What dyes and chemicals do we need to reorder?", "Compare standard and actual chemical use this month", "What did each customer order cost this month?"] },
  { area: "Dyeing: make a change", module: "customer_stock", prompts: ["Save the job that will miss its date", "Order the chemicals that are below their minimum"] },
  { area: "Dyeing: send it to me", module: "customer_stock", prompts: ["Email me re-dyeing by colour every Monday at 8", "Tell me when a dye goes more than 10 % over standard"] },
  { area: "Receivables", module: "receivables", prompts: ["Which invoices are overdue by more than 60 days?", "Which customers owe us the most right now?"] },
  { area: "Payables", module: "payables", prompts: ["Which bills are due this week?", "Show supplier balances that are over 30 days old"] },
  { area: "Accounting", module: "accounting", prompts: ["What was net profit this financial year to date?", "Show the trial balance as at last month end"] },
  { area: "Supply chain", module: "manufacturing", prompts: ["Which purchase orders are late?", "Which items are below their minimum stock?"] },
  { area: "Resources", module: "resources", prompts: ["Who has unapproved timesheets?", "Which projects are over their planned hours?"] },
];

function Bubble({ block, locked = false, onReportSaved }: { block: Shown; locked?: boolean; onReportSaved?: () => void }) {
  if (block.kind === "report") return <SaveReportCard offer={block} onSaved={onReportSaved ?? (() => {})} />;
  if (block.kind === "user") {
    return <div className="self-end max-w-[80%] rounded-lg bg-stone-800 px-3 py-2 text-[13px] text-stone-100 whitespace-pre-wrap">{block.text}</div>;
  }
  if (block.kind === "tool") {
    return (
      <div className="self-start inline-flex items-center gap-1.5 rounded-lg border border-stone-700 px-2 py-0.5 text-[11px] text-stone-400">
        <Database size={11} />{block.label}
      </div>
    );
  }
  if (block.kind === "error") return <p className="text-[13px] text-red-400 max-w-[68ch]">{block.text}</p>;
  if (block.kind === "message") return <OfferCard offer={block.offer} onSaved={onReportSaved} />;
  if (block.kind === "dyeing") return <PaxReport request={block.request} report={block.report} askedAt={block.askedAt} onSaved={onReportSaved} />;
  if (block.kind === "action") return <PaxActionCard action={block} locked={locked} />;
  return <PaxMarkdown text={block.text} />;
}

type Group = Shown | { kind: "activity"; labels: string[] };

/** Consecutive lookups fold into ONE line, so a long chain of work does not fill the screen. */
function groupBlocks(blocks: Shown[]): Group[] {
  const out: Group[] = [];
  for (const b of blocks) {
    const last = out[out.length - 1];
    if (b.kind !== "tool") { out.push(b); continue; }
    if (last && last.kind === "activity") last.labels.push(b.label);
    else out.push({ kind: "activity", labels: [b.label] });
  }
  return out;
}

/** One quiet line: what is happening now (or how much was done), with the steps behind a chevron. */
function Activity({ labels, live, seconds }: { labels: string[]; live: boolean; seconds: number }) {
  const [open, setOpen] = useState(false);
  const failed = labels.filter((l) => l.endsWith("(refused or failed)")).length;
  const head = live
    ? `${labels[labels.length - 1]}…`
    : `Looked at ${labels.length} ${labels.length === 1 ? "thing" : "things"}${failed ? `, ${failed} did not work` : ""}`;
  return (
    <div className="self-start text-[12px] text-stone-500 -my-1.5">
      <button type="button" onClick={() => setOpen((o) => !o)} className="inline-flex items-center gap-1.5 hover:text-stone-300" aria-expanded={open}>
        {live ? <Loader2 size={12} className="animate-spin" /> : <Database size={11} />}
        <span>{head}</span>
        {live && seconds > 0 && <span className="text-stone-600">{seconds}s</span>}
        <ChevronRight size={12} className={`transition-transform ${open ? "rotate-90" : ""}`} />
      </button>
      {open && <ul className="mt-1 ml-4 space-y-0 leading-snug">{labels.map((l, i) => <li key={i}>{l}</li>)}</ul>}
    </div>
  );
}

type ReadOnly = "org_switch" | "ai_writes_off" | "model" | null;
type PolicyInfo = {
  consentText: string; consented: boolean; isAdmin: boolean;
  policy: { allowedProviders: string[] | null; writesEnabled: boolean };
  access?: { mayPropose: boolean; readOnly: ReadOnly; modelSource: "own" | "default" | null };
};

/** Why this chat cannot propose changes, in words the user can act on. */
function readOnlyWhy(r: ReadOnly, source: "own" | "default" | null | undefined, isAdmin: boolean): string {
  if (r === "org_switch") return isAdmin
    ? "Turn on \"Let models propose changes\" under Admin controls."
    : "Your organisation admin has not allowed changes from PAX Console.";
  if (r === "ai_writes_off") return isAdmin
    ? "AI changes are switched off for the organisation in Settings → AI connections."
    : "Your organisation admin has switched off changes by AI.";
  if (r === "model") return source === "default"
    ? "The built-in model is set to read only on this platform."
    : "This model is not trusted to propose changes. Use a larger model under Your model.";
  return "";
}

const PROMPTS_KEY = "pax-saved-prompts";
const MAX_SAVED = 12;
const loadPrompts = (): string[] => {
  try { const v = JSON.parse(localStorage.getItem(PROMPTS_KEY) ?? "[]"); return Array.isArray(v) ? v.filter((x) => typeof x === "string").slice(0, MAX_SAVED) : []; } catch { return []; }
};
const storePrompts = (list: string[]) => { try { localStorage.setItem(PROMPTS_KEY, JSON.stringify(list)); } catch { /* a convenience only */ } };

/** A conversation as plain markdown, for keeping or sharing. Lookups are listed; their data is not stored, so it is not here. */
function exportMarkdown(blocks: Shown[]): string {
  return blocks.map((b) => {
    if (b.kind === "user") return `**You:** ${b.text}`;
    if (b.kind === "tool") return `_${b.label}_`;
    if (b.kind === "assistant") return b.text;
    if (b.kind === "action") return `> Proposed change (${b.status}): ${b.summary}`;
    if (b.kind === "dyeing") return `> Report: ${describeReport(b.request)}`;
    if (b.kind === "message") return b.offer.what === "report" ? `> Email offered: ${b.offer.title}` : "> Alert offered";
    if (b.kind === "report") return `> Report offered: ${b.about}`;
    return `> ${b.text}`;
  }).join("\n\n");
}

export function PaxConsole() {
  const { orgSettings } = useData();
  const [tab, setTab] = useState<"chat" | "reports" | "alerts" | "model" | "admin">("chat");
  // A link in an email opens the right tab.
  useEffect(() => { const t = new URLSearchParams(window.location.search).get("tab"); if (t === "reports" || t === "alerts") setTab(t); }, []);
  const [reportsKey, setReportsKey] = useState(0);
  const [model, setModel] = useState<PublicModel | null | undefined>(undefined);
  const [builtIn, setBuiltIn] = useState<PublicBuiltIn | null>(null);
  const [info, setInfo] = useState<PolicyInfo | null>(null);
  const [saved, setSaved] = useState<string[]>([]);
  const [convos, setConvos] = useState<Convo[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [blocks, setBlocks] = useState<Shown[]>([]);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [applyingAll, setApplyingAll] = useState(false);
  useEffect(() => {
    if (!busy) { setElapsed(0); return; }
    const t0 = Date.now();
    const id = setInterval(() => setElapsed(Math.floor((Date.now() - t0) / 1000)), 1000);
    return () => clearInterval(id);
  }, [busy]);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const busyRef = useRef(false); // set synchronously, so a double Enter cannot send twice before the state re-renders
  const openSeq = useRef(0);

  const loadConvos = useCallback(async () => {
    try {
      const j = await (await fetch("/api/pax-console/conversations")).json();
      setConvos(j.conversations ?? []);
    } catch { /* the list is a convenience */ }
  }, []);

  const loadPolicy = useCallback(() => {
    fetch("/api/pax-console/policy").then((r) => r.json()).then((j) => { if (j?.policy) setInfo(j); }).catch(() => {});
  }, []);

  useEffect(() => {
    fetch("/api/pax-console/settings").then((r) => r.json()).then((j) => { setModel(j.model ?? null); setBuiltIn(j.builtIn ?? null); }).catch(() => setModel(null));
    loadConvos();
    loadPolicy();
    setSaved(loadPrompts());
  }, [loadConvos, loadPolicy]);

  async function accept() {
    const res = await fetch("/api/pax-console/policy", { method: "POST" }).catch(() => null);
    if (res?.ok) setInfo((i) => (i ? { ...i, consented: true } : i));
  }

  function savePrompt() {
    const t = draft.trim();
    if (!t || saved.includes(t)) return;
    const next = [t, ...saved].slice(0, MAX_SAVED);
    setSaved(next);
    storePrompts(next);
  }

  function dropPrompt(p: string) {
    const next = saved.filter((x) => x !== p);
    setSaved(next);
    storePrompts(next);
  }

  function download() {
    const url = URL.createObjectURL(new Blob([exportMarkdown(blocks)], { type: "text/markdown" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = "pax-console-conversation.md";
    a.click();
    URL.revokeObjectURL(url);
  }

  useEffect(() => { if (blocks.length) endRef.current?.scrollIntoView({ block: "end" }); }, [blocks]);   // the examples are read from the top


  /** Apply every card still waiting, one after another, exactly as if each Apply had been pressed (no edits). */
  async function applyAll() {
    if (!activeId || applyingAll) return;
    const waiting = blocks.filter((b): b is Extract<UiBlock, { kind: "action" }> => b.kind === "action" && b.status === "pending");
    if (waiting.length < 2) return;
    setApplyingAll(true);
    try {
      for (const a of waiting) {
        await fetch(`/api/pax-console/actions/${a.id}`, {
          method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ decision: "apply" }),
        }).catch(() => null);
        // Show each card's outcome as soon as it lands, not only when the whole run ends.
        try {
          const j1 = await (await fetch(`/api/pax-console/conversations/${activeId}`)).json();
          if (j1?.blocks) setBlocks(j1.blocks);
        } catch { /* the final reload below still catches up */ }
      }
      const j = await (await fetch(`/api/pax-console/conversations/${activeId}`)).json();
      setBlocks(j.blocks ?? []);
    } finally { setApplyingAll(false); }
  }

  async function open(id: string) {
    if (busy) return;
    setTab("chat");
    const seq = ++openSeq.current;
    try {
      const j = await (await fetch(`/api/pax-console/conversations/${id}`)).json();
      if (seq !== openSeq.current) return; // a newer click won
      setActiveId(id);
      setBlocks(j.blocks ?? []);
    } catch {
      setBlocks([{ kind: "error", text: "Could not open that conversation." }]);
    }
  }

  function fresh() {
    if (busy) return;
    setActiveId(null);
    setBlocks([]);
    setTab("chat");
  }

  async function removeConvo(id: string) {
    if (busy) return; // deleting the conversation being answered would leave this screen pointing at nothing
    if (confirmId !== id) return setConfirmId(id);
    setConfirmId(null);
    await fetch(`/api/pax-console/conversations/${id}`, { method: "DELETE" });
    if (activeId === id) { setActiveId(null); setBlocks([]); }
    loadConvos();
  }

  function handle(ev: Record<string, any>) {
    if (ev.type === "conversation") setActiveId(ev.id);
    else if (ev.type === "tool") setBlocks((b) => [...b, { kind: "tool", label: toolLabel(ev.name, JSON.stringify(ev.args ?? {})) }]);
    else if (ev.type === "tool_done" && !ev.ok) {
      // Say so on the lookup's own chip: a refused read must not look like a successful one.
      setBlocks((b) => {
        const last = b.map((x) => x.kind).lastIndexOf("tool");
        return last < 0 ? b : b.map((x, i) => (i === last && x.kind === "tool" ? { ...x, label: `${x.label} (refused or failed)` } : x));
      });
    }
    else if (ev.type === "proposal") setBlocks((b) => [...b, { kind: "action", id: ev.id, method: ev.method, path: ev.path, query: ev.query, body: ev.body, summary: ev.summary, names: ev.names, status: "pending", result: null }]);
    else if (ev.type === "agent") setBlocks((b) => [...b, { kind: "tool", label: `${ev.name} agent: ${ev.question}` }]);
    else if (ev.type === "agent_failed") setBlocks((b) => [...b, { kind: "tool", label: `${ev.name} agent could not answer (refused or failed)` }]);
    else if (ev.type === "dyeing_report" && ev.report?.request) setBlocks((b) => [...b, { kind: "dyeing", request: ev.report.request, report: ev.report }]);
    else if (ev.type === "message_offer" && ev.offer?.what) setBlocks((b) => [...b, { kind: "message", offer: ev.offer }]);
    else if (ev.type === "report" && ev.definition && typeof ev.about === "string") setBlocks((b) => [...b, { kind: "report", definition: ev.definition, about: ev.about }]);
    else if (ev.type === "text" && ev.text) setBlocks((b) => [...b, { kind: "assistant", text: ev.text }]);
    else if (ev.type === "error") setBlocks((b) => [...b, { kind: "error", text: ev.message }]);
  }

  async function send(text: string) {
    const message = text.trim();
    if (!message || busy || busyRef.current || needsConsent) return;
    busyRef.current = true;
    setBusy(true);
    setDraft("");
    setBlocks((b) => [...b, { kind: "user", text: message }]);
    try {
      const res = await fetch("/api/pax-console/chat", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ conversationId: activeId ?? undefined, message, today: localToday(), tz: new Date().getTimezoneOffset() }),
      });
      if (!res.ok || !res.body) {
        const j = await res.json().catch(() => null);
        throw new Error(j?.error || "Something went wrong. Try again.");
      }
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let nl: number;
        while ((nl = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (line) { try { handle(JSON.parse(line)); } catch { /* a partial line is finished by the next read */ } }
        }
      }
    } catch (e) {
      setBlocks((b) => [...b, { kind: "error", text: e instanceof Error ? e.message : "Something went wrong. Try again." }]);
    } finally {
      busyRef.current = false;
      setBusy(false);
      loadConvos();
    }
  }

  // The newest answer, with the question and the reports it belongs to.
  const last = (() => {
    const end = blocks[blocks.length - 1];
    if (end?.kind !== "assistant") return null;
    const from = blocks.map((b) => b.kind).lastIndexOf("user"), q = blocks[from];
    return q?.kind === "user" ? { question: q.text, answer: end.text, requests: blocks.slice(from).flatMap((b) => (b.kind === "dyeing" ? [b.request] : [])) } : null;
  })();
  const hasAlerts = hasModule(orgSettings?.enabledModules, "customer_stock") && hasModule(orgSettings?.enabledModules, "manufacturing");
  const ideas = IDEAS.filter((i) => hasModule(orgSettings?.enabledModules, i.module));
  // Nothing to chat with only when the user has no model of their own AND the platform has no built-in one.
  const notConnected = model === null && builtIn === null;
  const needsConsent = info !== null && !info.consented;
  // Whether an admin has allowed proposals here. A model still has to be one that is trusted with them.
  // Decided on the server with the same check the chat uses, so the label never promises what the chat will not do.
  const mayChange = info?.access?.mayPropose === true;
  const why = info?.access && !mayChange ? readOnlyWhy(info.access.readOnly, info.access.modelSource, info.isAdmin) : "";
  const label = model ? `${providerById(model.provider)?.label ?? model.provider} · ${model.model}` : builtIn ? builtIn.label : null;
  const tabBtn = (on: boolean) => `h-8 px-3 rounded-lg text-[12px] ${on ? "bg-stone-700 text-stone-100" : "text-stone-400 hover:text-stone-200 hover:bg-stone-800"}`;

  return (
    <div className="flex flex-col h-[calc(100vh-44px)]">
      <div className="px-6 py-4 border-b border-stone-800 bg-stone-950 flex-shrink-0 flex flex-wrap items-center gap-4">
        <div>
          <h1 className="text-[20px] font-semibold text-white tracking-tight">PAX Intelligence</h1>
          <p className="text-[13px] text-stone-400 mt-0.5">Ask about your work and your books in plain words. You see only what your role allows.</p>
        </div>
        <div className="flex items-center gap-1 ml-2">
          <button type="button" aria-pressed={tab === "chat"} className={tabBtn(tab === "chat")} onClick={() => setTab("chat")}>Chat</button>
          <button type="button" aria-pressed={tab === "reports"} className={tabBtn(tab === "reports")} onClick={() => setTab("reports")}>Saved reports</button>
          {hasAlerts && <button type="button" aria-pressed={tab === "alerts"} className={tabBtn(tab === "alerts")} onClick={() => setTab("alerts")}>Alerts</button>}
          <button type="button" aria-pressed={tab === "model"} className={tabBtn(tab === "model")} onClick={() => setTab("model")}>Your model</button>
          {info?.isAdmin && <button type="button" aria-pressed={tab === "admin"} className={tabBtn(tab === "admin")} onClick={() => setTab("admin")}>Admin controls</button>}
        </div>
        <div className="flex-1" />
        {tab === "chat" && blocks.length > 0 && (
          <button type="button" onClick={download} className="h-8 px-3 rounded-lg text-[12px] text-stone-400 hover:text-stone-200 hover:bg-stone-800 inline-flex items-center gap-2"><Download size={13} />Export</button>
        )}
        {label && <span className="text-[12px] text-stone-400 border border-stone-700 rounded-lg px-2.5 py-1">{label}</span>}
        <span title={why || undefined} className={`text-[12px] rounded-lg px-2.5 py-1 ${mayChange ? "text-amber-300 bg-amber-500/10" : "text-emerald-400 bg-emerald-500/10"}`}>
          {mayChange ? "Changes ask first" : "Read only"}
        </span>
      </div>

      {tab === "reports" ? (
        <SavedReportsPanel reloadKey={reportsKey} />
      ) : tab === "alerts" && hasAlerts ? (
        <AlertsPanel />
      ) : tab === "model" ? (
        <PaxModelSettings model={model ?? null} builtIn={builtIn} onChange={(m) => { setModel(m); loadPolicy(); }} allowedProviders={info?.policy.allowedProviders ?? null} />
      ) : tab === "admin" && info?.isAdmin ? (
        <PaxOrgControls onSaved={loadPolicy} />
      ) : (
        <div className="flex flex-1 min-h-0">
          <aside className="hidden md:flex w-60 flex-shrink-0 flex-col border-r border-stone-800 bg-stone-950/60">
            <div className="p-3">
              <button type="button" onClick={fresh} className="w-full h-8 rounded-lg border border-stone-700 text-[13px] text-stone-200 hover:border-stone-600 inline-flex items-center justify-center gap-2">
                <MessageSquarePlus size={14} />New chat
              </button>
            </div>
            <div className="flex-1 overflow-y-auto px-2 pb-3 space-y-0.5">
              {convos.length === 0 && <p className="px-2 py-1 text-[12px] text-stone-500">Your conversations appear here.</p>}
              {convos.map((c) => (
                <div key={c.id} className={`group flex items-center gap-1 rounded-lg ${activeId === c.id ? "bg-stone-800" : "hover:bg-stone-900"}`}>
                  <button type="button" onClick={() => open(c.id)} className="flex-1 min-w-0 text-left px-2 py-1.5 text-[13px] text-stone-300 truncate">{c.title}</button>
                  <button type="button" aria-label={confirmId === c.id ? "Click again to delete" : "Delete conversation"} onClick={() => removeConvo(c.id)}
                    className={`mr-1 p-1 rounded-lg text-[11px] ${confirmId === c.id ? "text-red-400" : "text-stone-500 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 hover:text-red-400"}`}>
                    {confirmId === c.id ? "Delete?" : <Trash2 size={12} />}
                  </button>
                </div>
              ))}
            </div>
          </aside>

          <section className="flex-1 min-w-0 flex flex-col">
            <div className="flex-1 overflow-y-auto px-6 py-6">
              <div className="max-w-3xl mx-auto flex flex-col gap-3" aria-live="polite">
                {notConnected && (
                  <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-[13px] text-amber-200 flex flex-wrap items-center gap-3">
                    Connect your AI model to start chatting.
                    <button type="button" onClick={() => setTab("model")} className="h-7 px-3 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 text-amber-100 inline-flex items-center gap-2"><Settings2 size={13} />Your model</button>
                  </div>
                )}

                {needsConsent && info && (
                  <div className="rounded-lg border border-stone-700 bg-stone-900 p-4 space-y-3 max-w-[68ch]">
                    <p className="text-[13px] font-medium text-stone-100">Before you start</p>
                    <p className="text-[13px] leading-relaxed text-stone-300 whitespace-pre-wrap">{info.consentText}</p>
                    <button type="button" onClick={accept} className="h-8 px-3 rounded-lg bg-primary hover:bg-primary-hover text-white text-[13px] font-medium">I understand, continue</button>
                  </div>
                )}

                {blocks.length === 0 ? (
                  <div className="pt-6">
                    <h2 className="text-[20px] font-semibold text-white tracking-tight">What do you want to know?</h2>
                    <p className="text-[13px] text-stone-400 mt-1 mb-5 max-w-xl">
                      I already know every function in Prime Accountax. Ask in plain words. I read your data as you, so I only see what your role allows.
                      {mayChange ? " If I propose a change, it appears as a card and nothing happens until you press Apply." : ` I can only read here; I cannot change anything.${why ? ` ${why}` : ""}`}
                    </p>
                    <div className="grid gap-3 sm:grid-cols-2">
                      {ideas.map((i) => (
                        <div key={i.area} className="rounded-lg border border-stone-800 bg-stone-900/50 p-3">
                          <p className="text-[11px] font-medium uppercase tracking-wider text-stone-500 mb-1.5">{i.area}</p>
                          {i.prompts.map((p) => (
                            <button key={p} type="button" onClick={() => send(p)} disabled={notConnected || busy || needsConsent}
                              className="block w-full text-left px-2 py-1.5 -mx-1 rounded-lg text-[13px] text-stone-300 hover:bg-stone-800 disabled:opacity-50">{p}</button>
                          ))}
                        </div>
                      ))}
                    </div>
                  </div>
                ) : (
                  groupBlocks(blocks).map((g, i, all) => g.kind === "activity"
                    ? <Activity key={i} labels={g.labels} live={busy && i === all.length - 1} seconds={elapsed} />
                    : <Bubble key={i} block={g} locked={applyingAll} onReportSaved={() => setReportsKey((k) => k + 1)} />)
                )}
                {!busy && last && <AnswerFeedback key={`${activeId}:${blocks.length}`} conversationId={activeId} question={last.question} answer={last.answer} requests={last.requests} />}
                {busy && blocks[blocks.length - 1]?.kind !== "tool" && <div className="self-start inline-flex items-center gap-2 text-[12px] text-stone-500"><Loader2 size={12} className="animate-spin" />Working on it{elapsed > 0 ? ` ${elapsed}s` : ""}</div>}
                {(() => {
                  const n = blocks.filter((b) => b.kind === "action" && b.status === "pending").length;
                  return n >= 2 ? (
                    <button type="button" onClick={applyAll} disabled={applyingAll || busy}
                      className="self-start h-8 px-3 rounded-lg bg-primary hover:bg-primary-hover disabled:opacity-60 text-white text-[13px] font-medium inline-flex items-center gap-2">
                      {applyingAll ? <Loader2 size={13} className="animate-spin" /> : null}Apply all {n} waiting
                    </button>
                  ) : null;
                })()}
                <div ref={endRef} />
              </div>
            </div>

            <form className="px-6 pb-4 pt-2 flex-shrink-0" onSubmit={(e) => { e.preventDefault(); send(draft); }}>
              {(saved.length > 0 || draft.trim()) && (
                <div className="max-w-3xl mx-auto mb-2 flex flex-wrap items-center gap-1.5">
                  {saved.map((p) => (
                    <span key={p} className="inline-flex items-center rounded-lg border border-stone-700 text-[12px] text-stone-300">
                      <button type="button" onClick={() => setDraft(p)} className="px-2 py-0.5 max-w-[26ch] truncate hover:text-white" title={p}>{p}</button>
                      <button type="button" aria-label="Remove saved prompt" onClick={() => dropPrompt(p)} className="pr-1.5 text-stone-500 hover:text-red-400"><X size={11} /></button>
                    </span>
                  ))}
                  {draft.trim() && !saved.includes(draft.trim()) && saved.length < MAX_SAVED && (
                    <button type="button" onClick={savePrompt} className="px-2 py-0.5 rounded-lg text-[12px] text-stone-400 hover:text-stone-200 hover:bg-stone-800">Save as prompt</button>
                  )}
                </div>
              )}
              <div className="max-w-3xl mx-auto rounded-lg border border-stone-700 bg-stone-900 focus-within:border-primary p-2 flex items-end gap-2">
                <textarea
                  aria-label="Message" rows={2} value={draft} onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(draft); } }}
                  placeholder={notConnected ? "Connect your model first" : hasModule(orgSettings?.enabledModules, "customer_stock") ? "Ask about batches, colours, dyes, late jobs or your books" : "Ask about invoices, customers, or your books"}
                  className="flex-1 resize-none bg-transparent outline-none text-[13px] text-stone-100 placeholder:text-stone-600 px-1 py-1" />
                <button type="submit" aria-label="Send" disabled={busy || notConnected || needsConsent || !draft.trim()}
                  className="h-8 w-8 flex-shrink-0 rounded-lg bg-primary hover:bg-primary-hover text-white inline-flex items-center justify-center disabled:opacity-40">
                  <Send size={14} />
                </button>
              </div>
              <p className="max-w-3xl mx-auto mt-1.5 text-[11px] text-stone-500 text-center">Answers come from {model ? "your own model" : "the built-in model"} and your live data. Check important figures before you act on them.</p>
            </form>
          </section>
        </div>
      )}
    </div>
  );
}
