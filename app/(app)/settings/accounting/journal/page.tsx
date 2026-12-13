"use client";

/**
 * General Ledger — manual journal entries + trial balance.
 * The first UI on the posting engine (lib/ledger). A posted entry can't be
 * edited in place; a mistake is deleted (deleteDocument refuses if money has
 * actually settled against it) rather than reversed.
 */

import Link from "next/link";
import { useState, useEffect, useMemo } from "react";
import { ChevronLeft, Plus, X, RefreshCw, ChevronDown, ChevronUp, Trash2, Scale, BookOpen } from "lucide-react";
import { CURRENCIES } from "@/lib/accounting/currencies";
import { JOURNAL_REASONS } from "@/lib/accounting/entry-reasons";
import { formatTxnId, txnTypeLabel } from "@/lib/accounting/doc-format";
import { Drawer } from "@/components/form-kit";
import { Modal } from "@/components/ui";
import { QuickAdd } from "@/components/quick-add";
import { fmt } from "@/lib/format";
import { ListSearch, ListPeriodFilter, ListExportButton, usePeriodFilter, exportRowsToExcel } from "@/components/list-chrome";
import { inWindow } from "@/lib/list-period";
import {
  useListView, ListToolbar, ListChips, ListScroll, ListHead, type ListColumn,
  listTable, listRow, listCell, listNumCell,
} from "@/components/list-view";

type Line = {
  accountId: string; description: string; debit: string; credit: string;
  classId: string; locationId: string;
  nameType?: string; nameId?: string; nameLabel?: string;
};
type Entry = any;

const todayStr = () => new Date().toISOString().slice(0, 10);
const emptyLine = (): Line => ({ accountId: "", description: "", debit: "", credit: "", classId: "", locationId: "", nameType: "", nameId: "", nameLabel: "" });

// What "Name" a line needs, based on its account. A/R → Customer (required),
// A/P → Vendor (required), a payroll expense → Employee (optional).
function nameReq(acc: any): { kind: "Customer" | "Vendor" | "Employee"; required: boolean } | null {
  if (!acc) return null;
  if (acc.type === "Accounts Receivable") return { kind: "Customer", required: true };
  if (acc.type === "Accounts Payable") return { kind: "Vendor", required: true };
  const s = `${acc.subtype ?? ""} ${acc.name ?? ""}`.toLowerCase();
  if (/payroll|salaries|wages/.test(s)) return { kind: "Employee", required: false };
  return null;
}

const TYPE_GROUPS: [string, string[]][] = [
  ["Assets", ["Bank", "Accounts Receivable", "Other Current Asset", "Fixed Asset", "Other Asset"]],
  ["Liabilities", ["Accounts Payable", "Credit Card", "Other Current Liability", "Long Term Liability"]],
  ["Equity", ["Equity"]],
  ["Income", ["Income", "Other Income"]],
  ["Expenses", ["Cost of Goods Sold", "Expense", "Other Expense"]],
];

const ADD_ACCOUNT = "__add_account__";
const ALL_ACCOUNT_TYPES = TYPE_GROUPS.flatMap(([, types]) => types);

export default function JournalPage() {
  const [view, setView] = useState<"journal" | "tb">("journal");
  const [entries, setEntries] = useState<Entry[]>([]);
  const [accounts, setAccounts] = useState<any[]>([]);
  const [addForLine, setAddForLine] = useState<number | null>(null);
  const [addDim, setAddDim] = useState<{ kind: "class" | "location"; line: number } | null>(null);
  const [dims, setDims] = useState<any[]>([]);
  const [customers, setCustomers] = useState<any[]>([]);
  const [suppliers, setSuppliers] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [openId, setOpenId] = useState<string | null>(null);

  // New entry modal
  const [showNew, setShowNew] = useState(false);
  const [entryDate, setEntryDate] = useState(todayStr());
  const [docNumber, setDocNumber] = useState("");
  const [memo, setMemo] = useState("");
  const [reasonCode, setReasonCode] = useState("");
  const [lines, setLines] = useState<Line[]>([emptyLine(), emptyLine()]);
  const [homeCurrency, setHomeCurrency] = useState("");
  const [curr, setCurr] = useState("");     // entry currency
  const [rate, setRate] = useState("1");    // exchange rate: 1 <curr> = <rate> <home>
  const [posting, setPosting] = useState(false);
  const [errMsg, setErrMsg] = useState("");

  // Trial balance
  const [tbAsOf, setTbAsOf] = useState(todayStr());
  const [tb, setTb] = useState<any>(null);
  const [tbLoading, setTbLoading] = useState(false);

  async function load() {
    setLoading(true);
    try {
      const [e, a, d, c, s] = await Promise.all([
        fetch("/api/ledger/journal").then(r => r.json()),
        fetch("/api/accounting/accounts").then(r => r.json()),
        fetch("/api/accounting/dimensions").then(r => r.json()),
        fetch("/api/customers").then(r => r.json()).catch(() => []),
        fetch("/api/payables/suppliers").then(r => r.json()).catch(() => []),
      ]);
      fetch("/api/org/settings").then(r => r.json()).then((o: any) => {
        const home = o?.currency || "PKR";
        setHomeCurrency(home); setCurr(c0 => c0 || home);
      }).catch(() => {});
      setEntries(Array.isArray(e) ? e : []);
      setAccounts(Array.isArray(a) ? a.filter((x: any) => x.status !== "Inactive") : []);
      setDims(Array.isArray(d) ? d.filter((x: any) => x.status !== "Inactive") : []);
      setCustomers(Array.isArray(c) ? c : (Array.isArray(c?.customers) ? c.customers : []));
      setSuppliers(Array.isArray(s) ? s : (Array.isArray(s?.suppliers) ? s.suppliers : []));
    } finally { setLoading(false); }
  }
  useEffect(() => { load(); }, []);
  // Opened from the global "+ Create" launcher (…/journal?new=1).
  useEffect(() => {
    if (typeof window !== "undefined" && new URLSearchParams(window.location.search).get("new") === "1") setShowNew(true);
  }, []);
  // Suggest the next document number each time the form opens (editable).
  useEffect(() => {
    if (!showNew) return;
    let cancelled = false;
    fetch("/api/numbering?peek=Journal").then(r => r.json()).then(d => { if (!cancelled && d?.docNumber) setDocNumber(d.docNumber); }).catch(() => {});
    return () => { cancelled = true; };
  }, [showNew]);

  async function loadTb() {
    setTbLoading(true);
    try {
      const r = await fetch(`/api/ledger/trial-balance?asOf=${tbAsOf}`);
      setTb(await r.json());
    } finally { setTbLoading(false); }
  }
  useEffect(() => { if (view === "tb") loadTb(); }, [view, tbAsOf]);

  const classes   = useMemo(() => dims.filter(d => d.dimensionType === "Class"), [dims]);
  const locations = useMemo(() => dims.filter(d => ["Location", "Department"].includes(d.dimensionType)), [dims]);
  const accById   = useMemo(() => new Map(accounts.map(a => [a.id, a])), [accounts]);

  // Entries list — funnel-filter/sort columns, board-style. No column here
  // was previously filterable or sortable (the API returns them in a fixed
  // order), so this is purely additive; nothing that worked before stops.
  // Search + date period, same chrome as the other lists. Opens on All Time so
  // a default never hides an entry.
  const [jSearch, setJSearch] = useState("");
  const jPeriod = usePeriodFilter("all");
  const entryRows = useMemo(() => {
    const q = jSearch.trim().toLowerCase();
    return entries.map(e => ({
      ...e,
      entryLabel: e.docNumber ?? `JE-${e.entryNumber}`,
      total: (e.lines ?? []).reduce((s: number, l: any) => s + Number(l.debit || 0), 0),
      sourceLabel: txnTypeLabel(e.sourceType),
    })).filter(r => inWindow(r.entryDate, jPeriod.range) &&
      (!q || [r.entryLabel, r.memo, r.sourceLabel].some((v: any) => (v ?? "").toLowerCase().includes(q))));
  }, [entries, jSearch, jPeriod.range]);
  const JOURNAL_COLS = useMemo<ListColumn<any>[]>(() => [
    { key: "entry",  label: "Entry",  sort: r => r.entryLabel, filter: { kind: "text", value: r => r.entryLabel } },
    { key: "date",   label: "Date",   sort: r => r.entryDate },
    { key: "memo",   label: "Memo",   sort: r => r.memo, filter: { kind: "text", value: r => r.memo } },
    { key: "source", label: "Source", sort: r => r.sourceLabel, filter: { kind: "multi", value: r => r.sourceLabel } },
    { key: "amount", label: "Amount", align: "right", sort: r => r.total, descFirst: true },
    { key: "status", label: "Status", sort: r => r.status, filter: { kind: "multi", value: r => r.status } },
  ], []);
  // No defaultSort: the API's own row order is what this screen has always
  // shown, and column sort here is new — an addition, not a replacement.
  const jlv = useListView(entryRows, JOURNAL_COLS, { storageKey: "journal-entries" });

  const totals = useMemo(() => {
    const dr = lines.reduce((s, l) => s + (Number(l.debit) || 0), 0);
    const cr = lines.reduce((s, l) => s + (Number(l.credit) || 0), 0);
    return { dr: Math.round(dr * 100) / 100, cr: Math.round(cr * 100) / 100 };
  }, [lines]);
  const balanced = totals.dr > 0 && Math.abs(totals.dr - totals.cr) < 0.005;

  // Every A/R (Customer) and A/P (Vendor) line must name its party before posting.
  const namesOk = useMemo(() => lines.every(l => {
    if (!l.accountId) return true;
    const req = nameReq(accById.get(l.accountId));
    return !(req?.required) || !!(l.nameLabel && l.nameLabel.trim());
  }), [lines, accById]);
  const canPost = balanced && namesOk;

  function setLine(i: number, patch: Partial<Line>) {
    setLines(p => p.map((l, j) => j === i ? { ...l, ...patch } : l));
  }

  async function post(andNew = false) {
    setPosting(true); setErrMsg("");
    try {
      const foreign = curr !== homeCurrency;
      const r = foreign ? Number(rate) : 1;
      if (foreign && !(r > 0)) { setErrMsg("Enter a valid exchange rate."); setPosting(false); return; }

      // The GL is kept in HOME currency: convert each entered amount at the rate.
      // Amounts entered are the foreign amounts (fx); debit/credit sent are home.
      const active = lines.filter(l => l.accountId && (Number(l.debit) > 0 || Number(l.credit) > 0));
      const built = active.map(l => {
        const fd = Number(l.debit) || 0, fc = Number(l.credit) || 0;
        return {
          accountId: l.accountId,
          homeDebit:  Math.round(fd * r * 100) / 100,
          homeCredit: Math.round(fc * r * 100) / 100,
          fd, fc,
          description: l.description.trim() || null,
          classId: l.classId || null,
          locationId: l.locationId || null,
          nameType: l.nameType || null,
          nameId: l.nameId || null,
          nameLabel: (l.nameLabel || "").trim() || null,
        };
      });

      // Per-line rounding can leave home debits ≠ credits by a cent; nudge the
      // largest line on the heavier side so the ledger balances exactly.
      if (foreign) {
        const totD = Math.round(built.reduce((s, b) => s + b.homeDebit, 0) * 100) / 100;
        const totC = Math.round(built.reduce((s, b) => s + b.homeCredit, 0) * 100) / 100;
        const diff = Math.round((totD - totC) * 100) / 100;
        if (diff !== 0) {
          const side = diff > 0 ? "homeDebit" : "homeCredit";
          const target = built.filter(b => (b as any)[side] > 0).sort((a, b) => (b as any)[side] - (a as any)[side])[0];
          if (target) (target as any)[side] = Math.round(((target as any)[side] - Math.abs(diff)) * 100) / 100;
        }
      }

      const payload = {
        entryDate, memo: memo.trim() || undefined, docNumber: docNumber.trim() || undefined,
        reasonCode: reasonCode || null,
        lines: built.map(b => ({
          accountId: b.accountId,
          ...(b.homeDebit  > 0 ? { debit:  b.homeDebit }  : {}),
          ...(b.homeCredit > 0 ? { credit: b.homeCredit } : {}),
          description: b.description,
          classId: b.classId,
          locationId: b.locationId,
          nameType: b.nameType,
          nameId: b.nameId,
          nameLabel: b.nameLabel,
          ...(foreign ? { currency: curr, exchangeRate: r, fxDebit: b.fd || null, fxCredit: b.fc || null } : {}),
        })),
      };
      const res = await fetch("/api/ledger/journal", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) { setErrMsg(d.error || "Failed to post"); return; }
      // "Post and new" keeps the drawer open on a fresh entry (QBO's Save and new);
      // the next number is peeked again by bumping the open flag.
      if (andNew) { setShowNew(false); setTimeout(() => setShowNew(true), 0); } else setShowNew(false);
      setMemo(""); setReasonCode(""); setDocNumber(""); setLines([emptyLine(), emptyLine()]); setEntryDate(todayStr()); setCurr(homeCurrency); setRate("1");
      await load();
    } finally { setPosting(false); }
  }

  // A native confirm()/alert() is a browser popup that some embedded browsers
  // refuse and that freezes automation; the refusal (a locked period, a settled
  // entry) is the part a person most needs to read, so it stays on the page.
  const [delTarget, setDelTarget] = useState<Entry | null>(null);
  const [delErr, setDelErr] = useState("");
  const [deleting, setDeleting] = useState(false);
  function del(entry: Entry) { setDelErr(""); setDelTarget(entry); }
  async function confirmDelete() {
    if (!delTarget) return;
    setDeleting(true); setDelErr("");
    try {
      const res = await fetch(`/api/ledger/journal/${delTarget.id}`, { method: "DELETE" });
      if (!res.ok) { const d = await res.json().catch(() => ({})); setDelErr(d.error || "Failed to delete"); return; }
      setDelTarget(null);
      await load();
    } finally { setDeleting(false); }
  }

  // Matches list-view.tsx's (unexported) header-cell style — the Trial
  // Balance report table stays hand-rolled (it's a fixed, unfilterable
  // account-order report, not a funnel-filter list) but reads consistently.
  const thCls = "px-2 py-2 text-[11px] font-medium text-stone-500 whitespace-nowrap text-left";
  const inputCls = "w-full text-[12px] border border-stone-700 rounded-lg px-2 py-1.5 bg-stone-900 text-stone-200 placeholder-stone-600 outline-none focus:ring-1 focus:ring-primary";

  return (
    <div className="min-h-screen bg-stone-950 text-stone-200">
      <Modal open={!!delTarget} onClose={() => !deleting && setDelTarget(null)} center size="sm"
        title={delTarget ? `Delete ${delTarget.docNumber || `JE-${delTarget.entryNumber}`}?` : "Delete entry?"}
        footer={<>
          <button onClick={() => setDelTarget(null)} disabled={deleting} className="px-3 py-1.5 text-[13px] rounded-lg text-stone-300 hover:bg-stone-800">Cancel</button>
          <button onClick={confirmDelete} disabled={deleting} className="px-3 py-1.5 text-[13px] rounded-lg bg-rose-600 text-white hover:bg-rose-500 disabled:opacity-60">{deleting ? "Deleting…" : "Delete"}</button>
        </>}>
        <p className="text-[13px] text-stone-300">This removes the entry from the ledger and can't be undone.</p>
        {delErr && <div className="mt-3 text-[12px] text-rose-400 bg-rose-950/40 border border-rose-900 rounded-lg px-3 py-2">{delErr}</div>}
      </Modal>
      {addDim && (
        <QuickAdd kind={addDim.kind} onClose={() => setAddDim(null)}
          onCreated={(row) => {
            setDims(p => [...p, { ...row, dimensionType: row.dimensionType ?? (addDim.kind === "class" ? "Class" : "Location") }]);
            setLine(addDim.line, addDim.kind === "class" ? { classId: row.id } : { locationId: row.id });
            setAddDim(null);
          }} />
      )}
      {addForLine != null && (
        <QuickAdd kind="account" accountTypes={ALL_ACCOUNT_TYPES}
          onClose={() => setAddForLine(null)}
          onCreated={(row) => {
            setAccounts(p => [...p, row]);
            setLine(addForLine, { accountId: row.id, nameType: "", nameId: "", nameLabel: "" });
            setAddForLine(null);
          }} />
      )}
      <div className="max-w-5xl mx-auto px-4 py-6">
        <Link href="/accounting" className="inline-flex items-center gap-1 text-[12px] text-stone-500 hover:text-stone-300 mb-2">
          <ChevronLeft size={13} /> Accounting
        </Link>
        <div className="flex items-end justify-between flex-wrap gap-3 mb-5">
          <div>
            <h1 className="text-xl font-bold text-white">General Ledger</h1>
            <p className="text-[13px] text-stone-500 mt-0.5">Manual journal entries and the trial balance. A mistake is deleted, not edited in place.</p>
          </div>
          <div className="flex items-center gap-2">
            <button onClick={load} className="p-2 rounded-lg hover:bg-stone-800 text-stone-500" title="Refresh"><RefreshCw size={15} className={loading ? "animate-spin" : ""} /></button>
            <button onClick={() => { setErrMsg(""); setShowNew(true); }}
              className="flex items-center gap-1.5 text-[13px] font-semibold bg-primary text-white rounded-lg px-3.5 py-2 hover:bg-primary-hover transition-colors">
              <Plus size={14} /> New journal entry
            </button>
          </div>
        </div>

        {/* View toggle */}
        <div className="flex items-center gap-1 border-b border-stone-800 mb-4">
          <button onClick={() => setView("journal")}
            className={`flex items-center gap-1.5 text-[13px] font-medium px-3.5 py-2.5 border-b-2 -mb-px transition-colors ${view === "journal" ? "border-emerald-500 text-white" : "border-transparent text-stone-500 hover:text-stone-300"}`}>
            <BookOpen size={13} /> Journal <span className="text-[11px] text-stone-600">{entries.length}</span>
          </button>
          <button onClick={() => setView("tb")}
            className={`flex items-center gap-1.5 text-[13px] font-medium px-3.5 py-2.5 border-b-2 -mb-px transition-colors ${view === "tb" ? "border-emerald-500 text-white" : "border-transparent text-stone-500 hover:text-stone-300"}`}>
            <Scale size={13} /> Trial Balance
          </button>
        </div>

        {/* ══ Journal list ══ */}
        {view === "journal" && (
          loading ? (
            <div className="flex justify-center py-20"><div className="w-7 h-7 border-4 border-stone-700 border-t-emerald-500 rounded-full animate-spin" /></div>
          ) : entries.length === 0 ? (
            <div className="text-center py-16 border border-dashed border-stone-800 rounded-xl">
              <p className="text-stone-500 text-sm">No journal entries yet — post your first with the button above.</p>
            </div>
          ) : (
            <>
              <div className="rounded-t-xl border border-b-0 border-stone-800 overflow-hidden">
                <div className="flex items-center gap-2 px-3 py-2 border-b border-stone-800 flex-wrap">
                  <ListSearch value={jSearch} onChange={setJSearch} placeholder="Search entry #, memo, source…" />
                  <ListPeriodFilter state={jPeriod} label="Date" />
                </div>
                <ListToolbar lv={jlv} noun="entry" plural="entries" filtered={!!jSearch || jPeriod.period !== "all"}>
                  <ListExportButton onClick={() => exportRowsToExcel({
                    rows: jlv.rows,
                    columns: [
                      { header: "Entry", value: (r: any) => r.entryLabel, width: 14 },
                      { header: "Date", value: (r: any) => r.entryDate, width: 12 },
                      { header: "Memo", value: (r: any) => r.memo, width: 36 },
                      { header: "Source", value: (r: any) => r.sourceLabel, width: 18 },
                      { header: "Amount", value: (r: any) => r.total, width: 14 },
                      { header: "Status", value: (r: any) => r.status, width: 10 },
                    ],
                    sheet: "Journal", filename: "journal-entries.xlsx",
                  })} />
                </ListToolbar>
                <ListChips lv={jlv} />
              </div>
              <ListScroll lv={jlv} empty="No journal entries match the current filters.">
                <div className="overflow-x-auto rounded-b-xl border border-stone-800">
                  <table className={listTable}>
                    <ListHead lv={jlv} trailing={<th className="px-2 py-2 text-[11px] font-medium text-stone-500 whitespace-nowrap text-right">Actions</th>} />
                    <tbody>
                      {jlv.rows.map(e => {
                        const expanded = openId === e.id;
                        return (
                          <FragmentRow key={e.id}>
                            <tr className={`${listRow()} cursor-pointer ${e.status === "Reversed" ? "opacity-50" : ""}`}
                              onClick={() => setOpenId(expanded ? null : e.id)}>
                              <td className={`${listCell} font-mono text-[12px] text-stone-300`}>
                                <div>{e.entryLabel}</div>
                                {e.txnNo != null && <div className="text-[10px] text-stone-600" title="Backend Transaction ID">{formatTxnId(e.txnNo)}</div>}
                              </td>
                              <td className={`${listCell} text-[12px] text-stone-400 whitespace-nowrap`}>{e.entryDate}</td>
                              <td className={`${listCell} text-[13px] text-stone-300 max-w-[280px] truncate`}>{e.memo ?? "—"}</td>
                              <td className={listCell}>
                                <span className={`text-[10px] font-medium border rounded-full px-2 py-0.5 ${e.sourceType === "Manual" ? "bg-stone-800 text-stone-400 border-stone-700" : e.sourceType === "Reversal" ? "bg-amber-500/10 text-amber-400 border-amber-800" : "bg-sky-500/10 text-sky-400 border-sky-800"}`}>{e.sourceLabel}</span>
                              </td>
                              <td className={`${listNumCell} font-semibold text-white`}>{fmt.num2(e.total)}</td>
                              <td className={`${listCell} text-[12px]`}>
                                {e.status === "Reversed"
                                  ? <span className="text-amber-500">Reversed</span>
                                  : <span className="text-emerald-500">Posted</span>}
                              </td>
                              <td className={`${listCell} text-right whitespace-nowrap`} onClick={ev => ev.stopPropagation()}>
                                <Link href={`/accounting/transactions/${e.id}`} title="Open this document" className="mr-3 text-[11px] text-teal-400 hover:underline">Open</Link>
                                {e.status === "Posted" && e.sourceType !== "Reversal" && (
                                  <button onClick={() => del(e)} title="Delete this entry"
                                    className="inline-flex items-center gap-1 text-[11px] text-stone-500 hover:text-red-400">
                                    <Trash2 size={12} /> Delete
                                  </button>
                                )}
                                <button onClick={() => setOpenId(expanded ? null : e.id)} className="ml-2 text-stone-600 hover:text-stone-300">
                                  {expanded ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                                </button>
                              </td>
                            </tr>
                            {expanded && (
                              <tr className="bg-stone-900/40 border-b border-stone-800">
                                <td colSpan={7} className="px-6 py-3">
                                  <table className="w-full text-[12px]">
                                    <thead>
                                      <tr className="text-stone-600 text-[10px] uppercase tracking-wider">
                                        <th className="text-left py-1">Account</th><th className="text-left py-1">Description</th><th className="text-right py-1">Debit</th><th className="text-right py-1">Credit</th>
                                      </tr>
                                    </thead>
                                    <tbody>
                                      {(e.lines ?? []).map((l: any) => (
                                        <tr key={l.id} className="border-t border-stone-800/50">
                                          <td className="py-1.5 text-stone-300">{(accById.get(l.accountId) as any)?.name ?? l.accountId}</td>
                                          <td className="py-1.5 text-stone-500">{l.description ?? "—"}</td>
                                          <td className="py-1.5 text-right tabular-nums text-stone-200">{Number(l.debit) > 0 ? fmt.num2(Number(l.debit)) : ""}</td>
                                          <td className="py-1.5 text-right tabular-nums text-stone-200">{Number(l.credit) > 0 ? fmt.num2(Number(l.credit)) : ""}</td>
                                        </tr>
                                      ))}
                                </tbody>
                              </table>
                            </td>
                          </tr>
                        )}
                      </FragmentRow>
                    );
                  })}
                    </tbody>
                  </table>
                </div>
              </ListScroll>
            </>
          )
        )}

        {/* ══ Trial balance ══ */}
        {view === "tb" && (
          <>
            <div className="flex items-center gap-3 mb-3">
              <label className="text-[12px] text-stone-500">As of</label>
              <input type="date" value={tbAsOf} onChange={e => setTbAsOf(e.target.value)} className={`${inputCls} w-40`} />
              {tb && !tb.balanced && (
                <span className="text-[12px] font-semibold text-rose-400 bg-rose-950/40 border border-rose-900 rounded-lg px-3 py-1.5">
                  ⚠ TRIAL BALANCE DOES NOT BALANCE — posting engine integrity error
                </span>
              )}
            </div>
            {tbLoading ? (
              <div className="flex justify-center py-20"><div className="w-7 h-7 border-4 border-stone-700 border-t-emerald-500 rounded-full animate-spin" /></div>
            ) : !tb || tb.lines.length === 0 ? (
              <div className="text-center py-16 border border-dashed border-stone-800 rounded-xl">
                <p className="text-stone-500 text-sm">No postings up to this date.</p>
              </div>
            ) : (
              <div className="overflow-x-auto rounded-xl border border-stone-800">
                <table className={`${listTable} min-w-[560px]`}>
                  <thead className="bg-stone-900">
                    <tr className="border-b border-stone-800">
                      <th className={thCls}>Account</th><th className={thCls}>Type</th><th className={`${thCls} text-right`}>Debit</th><th className={`${thCls} text-right`}>Credit</th>
                    </tr>
                  </thead>
                  <tbody>
                    {tb.lines.map((l: any) => (
                      <tr key={l.accountId} className={listRow()}>
                        <td className={`${listCell} text-stone-200`}>{l.code ? <span className="font-mono text-[11px] text-stone-500 mr-2">{l.code}</span> : null}{l.name}</td>
                        <td className={`${listCell} text-[12px] text-stone-500`}>{l.type ?? "—"}</td>
                        <td className={`${listNumCell} text-stone-200`}>{l.debit > 0 ? fmt.num2(l.debit) : ""}</td>
                        <td className={`${listNumCell} text-stone-200`}>{l.credit > 0 ? fmt.num2(l.credit) : ""}</td>
                      </tr>
                    ))}
                    <tr className="bg-stone-900 font-bold">
                      <td className="px-3 py-2.5 text-white" colSpan={2}>TOTAL</td>
                      <td className="px-3 py-2.5 text-right tabular-nums text-white">{fmt.num2(tb.totalDebit)}</td>
                      <td className="px-3 py-2.5 text-right tabular-nums text-white">{fmt.num2(tb.totalCredit)}</td>
                    </tr>
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </div>

      {/* ══ New entry modal ══ */}
      {showNew && (
        <Drawer
          size="2xl"
          title="New journal entry"
          onClose={() => { if (!posting) setShowNew(false); }}
          // The whole box used to scroll, footer included, so on an entry with
          // more than a handful of lines "Post entry" — and the balanced/off-by
          // figure that tells you whether pressing it is even valid — sat below
          // the fold. Both are pinned now.
          footer={
            <div className="flex items-center justify-end gap-2">
              <button onClick={() => setShowNew(false)} disabled={posting} className="text-[13px] text-stone-400 hover:text-white px-3 py-2">Cancel</button>
              <button onClick={() => post(true)} disabled={posting || !canPost}
                className="text-[13px] font-medium text-stone-200 border border-stone-700 rounded-lg px-4 py-2 disabled:opacity-40 hover:bg-stone-800 transition-colors">
                Post and new
              </button>
              <button onClick={() => post(false)} disabled={posting || !canPost}
                className="text-[13px] font-semibold bg-primary text-white rounded-lg px-4 py-2 disabled:opacity-40 hover:bg-primary-hover transition-colors">
                {posting ? "Posting…" : "Post entry"}
              </button>
            </div>
          }
        >
            <div className="space-y-4">
              {errMsg && <div className="text-[12px] text-rose-400 bg-rose-950/40 border border-rose-900 rounded-lg px-3 py-2">{errMsg}</div>}
              <div className="flex gap-3 flex-wrap">
                <div className="w-40">
                  <label className="block text-[11px] font-semibold text-stone-500 uppercase tracking-wider mb-1">Journal no.</label>
                  <input value={docNumber} onChange={e => setDocNumber(e.target.value)} placeholder="Auto" className={`${inputCls} font-mono`} />
                </div>
                <div className="w-40">
                  <label className="block text-[11px] font-semibold text-stone-500 uppercase tracking-wider mb-1">Date *</label>
                  <input type="date" value={entryDate} onChange={e => setEntryDate(e.target.value)} className={inputCls} />
                </div>
                <div className="w-44">
                  <label className="block text-[11px] font-semibold text-stone-500 uppercase tracking-wider mb-1">Purpose *</label>
                  <select value={reasonCode} onChange={e => setReasonCode(e.target.value)} className={`${inputCls} bg-stone-950`}>
                    <option value="">Choose…</option>
                    {JOURNAL_REASONS.map(r => <option key={r.code} value={r.code}>{r.label}</option>)}
                  </select>
                </div>
                <div className="flex-1 min-w-[200px]">
                  <label className="block text-[11px] font-semibold text-stone-500 uppercase tracking-wider mb-1">Memo</label>
                  <input value={memo} onChange={e => setMemo(e.target.value)} placeholder="What is this entry for?" className={inputCls} />
                </div>
                <div className="w-36">
                  <label className="block text-[11px] font-semibold text-stone-500 uppercase tracking-wider mb-1">Currency</label>
                  <select value={curr} onChange={e => setCurr(e.target.value)} className={inputCls}>
                    {homeCurrency && !CURRENCIES.some(c => c.code === homeCurrency) && <option value={homeCurrency}>{homeCurrency} (home)</option>}
                    {CURRENCIES.map(c => <option key={c.code} value={c.code}>{c.code}{c.code === homeCurrency ? " (home)" : ""}</option>)}
                  </select>
                </div>
                {curr !== homeCurrency && (
                  <div className="w-44">
                    <label className="block text-[11px] font-semibold text-stone-500 uppercase tracking-wider mb-1">Exchange rate *</label>
                    <input type="number" step="0.000001" min="0" value={rate} onChange={e => setRate(e.target.value)} className={inputCls} />
                    <div className="text-[10px] text-stone-500 mt-1">1 {curr} = {rate || "?"} {homeCurrency}</div>
                  </div>
                )}
              </div>

              {/* Lines */}
              <div className="rounded-xl border border-stone-800 overflow-hidden">
                <table className="w-full text-[12px]">
                  <thead className="bg-stone-950/60">
                    <tr className="text-stone-600 text-[10px] uppercase tracking-wider">
                      <th className="text-left px-2 py-2.5 w-8">#</th>
                      <th className="text-left px-2 py-2.5 w-[22%]">Account *</th>
                      <th className="text-right px-2 py-2.5 w-28">Debit</th>
                      <th className="text-right px-2 py-2.5 w-28">Credit</th>
                      <th className="text-left px-2 py-2.5">Description</th>
                      <th className="text-left px-2 py-2.5 w-[20%]">Name</th>
                      <th className="text-left px-2 py-2.5 w-28">Class</th>
                      <th className="text-left px-2 py-2.5 w-28">Location</th>
                      <th className="w-8" />
                    </tr>
                  </thead>
                  <tbody>
                    {lines.map((l, i) => {
                      const req = nameReq(accById.get(l.accountId));
                      const partyList = req?.kind === "Customer" ? customers : req?.kind === "Vendor" ? suppliers : [];
                      const dlId = `party-${req?.kind ?? ""}-${i}`;
                      return (
                      <tr key={i} className="border-t border-stone-800/60">
                        <td className="px-2 py-1.5 text-stone-600 tabular-nums text-center">{i + 1}</td>
                        <td className="px-1.5 py-1.5">
                          <select value={l.accountId}
                            onChange={e => e.target.value === ADD_ACCOUNT
                              ? setAddForLine(i)
                              : setLine(i, { accountId: e.target.value, nameType: "", nameId: "", nameLabel: "" })}
                            className={inputCls}>
                            <option value="">Pick account…</option>
                            {TYPE_GROUPS.map(([group, types]) => {
                              const opts = accounts.filter(a => types.includes(a.type));
                              if (!opts.length) return null;
                              return (
                                <optgroup key={group} label={group}>
                                  {opts.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
                                </optgroup>
                              );
                            })}
                            <option value={ADD_ACCOUNT}>+ Add new account…</option>
                          </select>
                        </td>
                        <td className="px-1.5 py-1.5"><input type="number" step="0.01" min="0" value={l.debit}
                          onChange={e => setLine(i, { debit: e.target.value, ...(e.target.value ? { credit: "" } : {}) })}
                          className={`${inputCls} text-right`} /></td>
                        <td className="px-1.5 py-1.5"><input type="number" step="0.01" min="0" value={l.credit}
                          onChange={e => setLine(i, { credit: e.target.value, ...(e.target.value ? { debit: "" } : {}) })}
                          className={`${inputCls} text-right`} /></td>
                        <td className="px-1.5 py-1.5"><input value={l.description} onChange={e => setLine(i, { description: e.target.value })} className={inputCls} /></td>
                        <td className="px-1.5 py-1.5">
                          {req ? (
                            <>
                              <input list={dlId} value={l.nameLabel ?? ""} placeholder={`${req.kind}${req.required ? " *" : ""}`}
                                onChange={e => {
                                  const val = e.target.value;
                                  const match = partyList.find((p: any) => (p.name ?? p.displayName ?? "").toLowerCase() === val.toLowerCase());
                                  setLine(i, { nameType: req.kind, nameLabel: val, nameId: match?.id ?? "" });
                                }}
                                className={`${inputCls} ${req.required && !(l.nameLabel && l.nameLabel.trim()) ? "border-amber-600" : ""}`} />
                              {partyList.length > 0 && (
                                <datalist id={dlId}>{partyList.map((p: any) => <option key={p.id} value={p.name ?? p.displayName} />)}</datalist>
                              )}
                            </>
                          ) : <span className="text-stone-700 pl-1">—</span>}
                        </td>
                        <td className="px-1.5 py-1.5">
                          <select value={l.classId} onChange={e => e.target.value === ADD_ACCOUNT ? setAddDim({ kind: "class", line: i }) : setLine(i, { classId: e.target.value })} className={inputCls}>
                            <option value="">—</option>
                            {classes.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                            <option value={ADD_ACCOUNT}>+ Add new class…</option>
                          </select>
                        </td>
                        <td className="px-1.5 py-1.5">
                          <select value={l.locationId} onChange={e => e.target.value === ADD_ACCOUNT ? setAddDim({ kind: "location", line: i }) : setLine(i, { locationId: e.target.value })} className={inputCls}>
                            <option value="">—</option>
                            {locations.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                            <option value={ADD_ACCOUNT}>+ Add new location…</option>
                          </select>
                        </td>
                        <td className="px-1.5 py-1.5 text-center">
                          {lines.length > 2 && (
                            <button onClick={() => setLines(p => p.filter((_, j) => j !== i))} className="text-stone-600 hover:text-rose-400"><X size={13} /></button>
                          )}
                        </td>
                      </tr>
                      );
                    })}
                  </tbody>
                </table>
                <div className="flex items-center justify-between px-3 py-2 bg-stone-950/60 border-t border-stone-800">
                  <button onClick={() => setLines(p => [...p, emptyLine()])} className="text-[12px] text-emerald-400 hover:text-emerald-300 font-medium">+ Add line</button>
                  <div className="flex items-center gap-4 text-[12px] tabular-nums">
                    <span className="text-stone-500">Debits <span className="text-stone-200 font-semibold ml-1">{fmt.num2(totals.dr)}</span></span>
                    <span className="text-stone-500">Credits <span className="text-stone-200 font-semibold ml-1">{fmt.num2(totals.cr)}</span></span>
                    <span className={`font-semibold px-2 py-0.5 rounded-full text-[11px] border ${balanced ? "text-emerald-400 bg-emerald-500/10 border-emerald-800" : "text-rose-400 bg-rose-500/10 border-rose-900"}`}>
                      {balanced ? "Balanced ✓" : `Off by ${fmt.num2(Math.abs(totals.dr - totals.cr))}`}
                    </span>
                  </div>
                </div>
              </div>
            </div>
        </Drawer>
      )}
    </div>
  );
}

function FragmentRow({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}
