"use client";

import { Fragment, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useJob } from "@/components/use-job";
import { Plus, RefreshCw, Check, ChevronDown, ChevronRight, Layers, Loader, Trash2, Printer, Download, Route, CalendarCheck, Send, Settings2 } from "lucide-react";
import { PoStageChip, usePoStages, findStage, type PoStageSet } from "@/components/po-stage-chip";
import { PoItemsPanel } from "@/components/po-items-panel";
import { SendPoDrawer, ReviewProposalDrawer, RejectPoDrawer, ManageStagesDrawer } from "@/components/po-workflow-drawers";
import { EdiSendDrawer, EDI_PO, EDI_SO_ACK } from "@/components/edi-send-drawer";
import { useData } from "@/components/data-provider";
import { hasModule } from "@/lib/modules";
import { isManuallySettable } from "@/lib/accounting/po-workflow";
import { controlCompact, controlInset, tableHead, Drawer, DrawerFooter, Field, SelectField } from "@/components/form-kit";
import { fmt, formatDate, localToday } from "@/lib/format";
import {
  useListView, ListPage, ListPageHeader, ListDivider, ListToolbar, ListChips, ListScroll, ListHead, ListFoot,
  sumByCurrency, MoneyStack, listTable, listRow, listCheckCell, listCheckbox, listMoneyCell, type ListColumn,
} from "@/components/list-view";
import {
  ListSearch, ListPeriodFilter, ListSelectionBar, ListExportButton, usePeriodFilter, useRowSelection,
  exportRowsToExcel, type ExportColumn,
} from "@/components/list-chrome";
import { inWindow } from "@/lib/list-period";
import { Badge, Button } from "@/components/ui";
import { askConfirm } from "@/lib/dialogs";
import { TxnPeek, isRowClickOnControl } from "@/components/txn-peek";

type Kind = "estimates" | "purchase-orders" | "sales-orders";
// `icon` was dropped: the shared ListPageHeader (unlike this file's old
// hand-rolled header) has no leading-icon slot — neither reference page
// (invoices, payables/purchase-orders) shows one either, so this isn't a
// regression, it's the same header shape every other converted list uses.
const META: Record<Kind, { title: string; singular: string; newType: string; convertTo: string; invoiceVerb: string; billed: string; fulfil?: string }> = {
  "estimates":       { title: "Estimates",       singular: "estimate",       newType: "Estimate",     convertTo: "invoice", invoiceVerb: "Invoice", billed: "Invoiced" },
  "purchase-orders": { title: "Purchase Orders", singular: "purchase order", newType: "PurchaseOrder", convertTo: "bill",    invoiceVerb: "Bill", billed: "Billed" },
  // Sales Orders are fulfilled via Shipping (not converted directly), so the
  // convert action is hidden — see `canConvert` below.
  "sales-orders":    { title: "Sales Orders",    singular: "sales order",    newType: "SalesOrder",   convertTo: "",        invoiceVerb: "", billed: "Invoiced", fulfil: "/supply-chain/shipping" },
};
const linkType = (k: Kind) => k === "estimates" ? "Estimate" : k === "purchase-orders" ? "PurchaseOrder" : "SalesOrder";

/** Kept for the modal's own internal figures (running total, remaining-amount
 *  messages) — those aren't part of the shared list table, so they keep the
 *  plain 2dp display this file always used rather than adopting fmt.money
 *  everywhere. The list table itself (below) uses fmt.money, to read
 *  consistently with the toolbar/footer totals the shared list shell draws
 *  from the same `money` column definition. */
const money = (n: number) => n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });

interface DocRow {
  id: string;
  docNumber: string | null;
  partyLabel: string | null;
  issueDate: string;
  expiryDate: string | null;
  currency: string | null;
  total: number;
  status: "Open" | "Partial" | "Closed";
  invoicedNet: number;
  netTotal: number;
  remainingNet: number;
  pct: number;
  salesOrderId: string | null;
  partyRef: string | null;
  promisedDate: string | null;
  confirmation: "Unconfirmed" | "Sent" | "Confirmed";
  stage: string | null;          // derived stage key (lib/accounting/po-workflow.ts); null for estimates
  manualStage: string | null;
  rejectReason: string | null;
  sentAt: string | null;
  lineCount: number;
}

// Purchase orders carry a derived stage; a sales order shows its commitment status on the same chip.
const stageKeyOf = (r: DocRow) =>
  r.stage ?? (r.confirmation === "Confirmed" ? "Confirmed" : r.confirmation === "Sent" ? "Sent" : "Created");

function buildColumns(kind: Kind, stages: PoStageSet): ListColumn<DocRow>[] {
  const meta = META[kind];
  const partyLabel = kind === "purchase-orders" ? "Supplier" : "Customer";
  const confirmable: ListColumn<DocRow>[] = kind === "estimates" ? [] : [
    { key: "stage", label: "Stage",
      sort: r => findStage(stages, stageKeyOf(r)).label, filter: { kind: "multi", value: r => findStage(stages, stageKeyOf(r)).label } },
  ];
  return [
    { key: "docNumber", label: "Number", sort: r => r.docNumber ?? "" },
    { key: "party", label: partyLabel, sort: r => r.partyLabel ?? "", filter: { kind: "multi", value: r => r.partyLabel } },
    { key: "issueDate", label: "Date", sort: r => r.issueDate },
    ...confirmable,
    { key: "total", label: "Total", sort: r => Number(r.total ?? 0), descFirst: true, align: "right",
      money: r => ({ amount: Number(r.total ?? 0), currency: r.currency }) },
    // The one visible column doubles as the status filter — Open/Partial/Closed
    // isn't shown as its own badge column (the progress bar + remaining-amount
    // line already carries that information visually, as it always has), but
    // filtering by the underlying status is still useful, so it hangs off this
    // column rather than adding a column the table never used to have.
    { key: "progress", label: meta.fulfil ? "Fulfilment" : meta.billed, sort: r => r.pct,
      filter: { kind: "multi", value: r => r.status } },
  ];
}

/** What Export Excel writes — more than the table shows (the delivery date, the
 *  counterparty's reference, what has been invoiced and what remains). */
function exportColumns(kind: Kind, stages: PoStageSet): ExportColumn<DocRow>[] {
  const meta = META[kind];
  const partyLabel = kind === "purchase-orders" ? "Supplier" : "Customer";
  const confirmable: ExportColumn<DocRow>[] = kind === "estimates" ? [] : [
    { header: "Stage", value: r => findStage(stages, stageKeyOf(r)).label, width: 20 },
    { header: kind === "purchase-orders" ? "Supplier confirmation" : "Commitment", value: r => r.confirmation, width: 20 },
    { header: "Promised date", value: r => r.promisedDate, width: 14 },
    { header: kind === "purchase-orders" ? "Supplier ref" : "Customer PO no.", value: r => r.partyRef, width: 18 },
  ];
  return [
    { header: "Number", value: r => r.docNumber, width: 14 },
    { header: partyLabel, value: r => r.partyLabel, width: 30 },
    { header: "Date", value: r => r.issueDate, width: 12 },
    { header: kind === "estimates" ? "Expires" : "Requested date", value: r => r.expiryDate, width: 14 },
    ...confirmable,
    { header: "Currency", value: r => r.currency, width: 9 },
    { header: "Total", value: r => Number(r.total ?? 0), width: 14 },
    ...(meta.fulfil ? [] : [
      { header: `${meta.billed} (net)`, value: (r: DocRow) => r.invoicedNet, width: 14 },
      { header: "Remaining (net)", value: (r: DocRow) => r.remainingNet, width: 14 },
    ]),
    { header: meta.fulfil ? "Fulfilled %" : `${meta.billed} %`, value: r => r.pct, width: 12 },
    { header: "Status", value: r => r.status, width: 10 },
  ];
}

export function TradeDocList({ kind }: { kind: Kind }) {
  const { may } = useJob();
  const meta = META[kind];
  const [rows, setRows] = useState<DocRow[] | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [msg, setMsg] = useState("");
  const [expanded, setExpanded] = useState<string | null>(null);
  const [links, setLinks] = useState<Record<string, any[]>>({});
  const [modal, setModal] = useState<any | null>(null);
  const [confirming, setConfirming] = useState<DocRow | null>(null);
  const { stages, reload: reloadStages } = usePoStages();
  const [sending, setSending] = useState<string[] | null>(null);
  // EDI (module "edi"): generate the X12 850 for one PO, download, mark sent.
  const { orgSettings } = useData() as any;
  const ediOn = hasModule(orgSettings?.enabledModules, "edi");
  const [ediFor, setEdiFor] = useState<DocRow | null>(null);
  const [reviewing, setReviewing] = useState<DocRow | null>(null);
  const [rejecting, setRejecting] = useState<DocRow | null>(null);
  const [managing, setManaging] = useState(false);
  const [stageMenu, setStageMenu] = useState<string | null>(null);
  const isPo = kind === "purchase-orders";

  async function load() {
    // The viewer's own calendar day decides what is late.
    const r = await fetch(`/api/trade-documents/${kind}?today=${localToday()}`).then(x => x.json()).catch(() => []);
    setRows(Array.isArray(r) ? r : []);
  }

  async function setStage(r: DocRow, stage: string | null) {
    setStageMenu(null); setMsg("");
    const res = await fetch(`/api/trade-documents/purchase-orders/${r.id}/workflow`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "stage", stage }) });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) { setMsg(d?.error || "Could not change the stage."); return; }
    setMsg(stage ? `${r.docNumber ?? "Order"} → ${findStage(stages, stage).label}.` : `${r.docNumber ?? "Order"} stage is automatic again.`);
    load();
  }

  async function reopenOrder(r: DocRow) {
    setMsg("");
    const res = await fetch(`/api/trade-documents/purchase-orders/${r.id}/workflow`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "reopen" }) });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) { setMsg(d?.error || "Could not reopen the order."); return; }
    setMsg(`${r.docNumber ?? "Order"} reopened.`); load();
  }
  useEffect(() => { setRows(null); setMsg(""); setExpanded(null); setLinks({}); load(); }, [kind]);

  async function invoiceFull(id: string) {
    if (!await askConfirm(`Create a ${meta.convertTo} for the full remaining amount?`)) return;
    setBusyId(id); setMsg("");
    try {
      const res = await fetch(`/api/trade-documents/${kind}/${id}/convert`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
      const d = await res.json();
      if (!res.ok) { setMsg(d.error || "Failed"); return; }
      setMsg(`Created ${meta.convertTo} ${d.docNumber ?? ""} · TXN-${String(d.txnNo ?? 0).padStart(6, "0")}${d.status === "Closed" ? " — fully invoiced." : ` — ${money(d.remainingNet)} still remaining.`}`);
      await load(); if (expanded === id) openLinks(id, true);
    } finally { setBusyId(null); }
  }

  async function del(id: string, no: string) {
    if (!await askConfirm(`Delete ${meta.singular} ${no || ""}? This can't be undone.`)) return;
    setBusyId(id); setMsg("");
    try {
      const res = await fetch(`/api/trade-documents/${kind}/${id}`, { method: "DELETE" });
      if (!res.ok) { setMsg((await res.json().catch(() => ({})))?.error || "Could not delete."); return; }
      await load();
    } finally { setBusyId(null); }
  }

  async function openLinks(id: string, force = false) {
    if (!force && expanded === id) { setExpanded(null); return; }
    setExpanded(id);
    const l = await fetch(`/api/transactions/links?type=${linkType(kind)}&id=${id}`).then(r => r.json()).catch(() => []);
    setLinks(m => ({ ...m, [id]: Array.isArray(l) ? l : [] }));
  }

  // The same page chrome as Invoices: search, status, date period, row
  // selection and Export Excel (components/list-chrome.tsx). The period opens
  // on "All Time" — Invoices opens on last month, but an open order from last
  // quarter must never be hidden by a default.
  const [search, setSearch] = useState("");
  // Document whose summary panel is open (QBO opens one on a row click).
  const [peekId, setPeekId] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState("");
  const period = usePeriodFilter("all");

  const scoped = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (rows ?? []).filter(r =>
      inWindow(r.issueDate, period.range) &&
      (!statusFilter || r.status === statusFilter) &&
      (!q || [r.docNumber, r.partyLabel, r.partyRef].some(v => (v ?? "").toLowerCase().includes(q))));
  }, [rows, period.range, statusFilter, search]);

  const columns = buildColumns(kind, stages);
  const lv = useListView(scoped, columns, { storageKey: `trade-docs-${kind}`, summary: "total" });
  const sel = useRowSelection(lv.rows);
  const pageFiltered = !!(search || statusFilter || period.period !== "all");
  const selectedRows = lv.rows.filter(r => sel.isSelected(r.id));
  const selectedTotals = sumByCurrency(selectedRows, r => ({ amount: Number(r.total ?? 0), currency: r.currency }));
  const plural = `${meta.singular}s`;

  async function delSelected() {
    const n = selectedRows.length;
    if (!await askConfirm(`Delete ${n} ${n === 1 ? meta.singular : plural}? This can't be undone.`)) return;
    setBusyId("bulk"); setMsg("");
    try {
      let failed = 0; let firstError = "";
      for (const r of selectedRows) {
        const res = await fetch(`/api/trade-documents/${kind}/${r.id}`, { method: "DELETE" });
        if (!res.ok) {
          failed++;
          if (!firstError) firstError = (await res.json().catch(() => ({})))?.error || "";
        }
      }
      sel.clear();
      await load();
      setMsg(failed
        ? `Deleted ${n - failed} of ${n}. ${failed} could not be deleted${firstError ? ` — ${firstError}` : ""}.`
        : `Deleted ${n} ${n === 1 ? meta.singular : plural}.`);
    } finally { setBusyId(null); }
  }

  // Several orders for ONE supplier go out in a single email; mixing suppliers is refused.
  function sendSelected() {
    const suppliers = new Set(selectedRows.map(r => r.partyLabel ?? ""));
    if (suppliers.size > 1) { setMsg("Select orders for one supplier at a time to send them together."); return; }
    setSending(selectedRows.map(r => r.id));
  }

  const exportExcel = () => exportRowsToExcel({
    rows: selectedRows.length ? selectedRows : lv.rows,
    columns: exportColumns(kind, stages),
    sheet: meta.title,
    filename: `${meta.title.replace(/\s+/g, "_")}_${period.label.replace(/\s+/g, "_")}_${localToday()}.xlsx`,
  });

  const titleLower = meta.title.toLowerCase();
  return (
    <ListPage>
      <ListPageHeader title={meta.title}
        subtitle={rows === null ? "Loading…" : `${lv.rows.length} ${lv.rows.length === 1 ? meta.singular : plural} · Date: ${period.label}`}>
        <ListSearch value={search} onChange={setSearch}
          placeholder={`Search ${meta.singular} #, ${kind === "purchase-orders" ? "supplier" : "customer"}, ref…`} />
        <SelectField value={statusFilter} onChange={e => setStatusFilter(e.target.value)} aria-label="Filter by status" className="w-auto h-8 text-[12px]">
          <option value="">All statuses</option>
          <option value="Open">Open</option>
          <option value="Partial">Partial</option>
          <option value="Closed">Closed</option>
        </SelectField>
        <ListPeriodFilter state={period} label="Date" />
        <ListDivider />
        <button onClick={load} className="p-2 rounded-lg hover:bg-stone-800 text-stone-500" title="Refresh">
          <RefreshCw size={15} className={rows === null ? "animate-spin" : ""} />
        </button>
        <Link href={`/accounting/new/${meta.newType}`} className="flex items-center gap-1.5 text-[13px] font-semibold bg-primary text-white rounded-lg px-3.5 py-2 hover:bg-primary-hover">
          <Plus size={14} /> New {meta.singular}
        </Link>
      </ListPageHeader>

      {rows !== null && rows.length > 0 && (
        <div className="flex gap-3 px-6 py-3 border-b border-stone-800 bg-stone-950 shrink-0 flex-wrap">
          {(["Open", "Partial", "Closed"] as const).map(st => {
            const list = rows.filter(r => r.status === st);
            return (
              <button key={st} onClick={() => setStatusFilter(statusFilter === st ? "" : st)}
                className={`flex-1 min-w-[160px] text-left rounded-lg ring-1 px-4 py-3 transition-colors ${statusFilter === st ? "ring-stone-500 bg-stone-800" : "ring-stone-800 bg-stone-900 hover:bg-stone-800/60"}`}>
                <div className="text-[11px] uppercase tracking-wider text-stone-500 font-semibold">{st}</div>
                <div className="text-[15px] font-semibold text-stone-100 tabular-nums mt-0.5">
                  <MoneyStack totals={sumByCurrency(list, r => ({ amount: Number(r.total ?? 0), currency: r.currency }))} />
                </div>
                <div className="text-[11px] text-stone-500">{list.length} {list.length === 1 ? meta.singular : plural}</div>
              </button>
            );
          })}
        </div>
      )}

      {sel.count > 0 && (
        <ListSelectionBar onClear={sel.clear}
          summary={<>{sel.count} selected · {Object.entries(selectedTotals).sort((a, b) => b[1] - a[1]).map(([c, v]) => fmt.money(v, c)).join(" · ") || fmt.money(0)}</>}>
          {isPo && (
            <Button variant="secondary" size="sm" icon={Send} onClick={sendSelected}>
              Send to supplier
            </Button>
          )}
          <Button variant="danger" size="sm" icon={Trash2} onClick={delSelected} disabled={busyId === "bulk"}>
            {busyId === "bulk" ? "Deleting…" : `Delete ${sel.count}`}
          </Button>
        </ListSelectionBar>
      )}

      {msg && (
        <div className="mx-4 mt-3 text-[12px] text-emerald-400 inline-flex items-center gap-1.5 bg-emerald-950/30 border border-emerald-900 rounded-lg px-3 py-2 w-fit shrink-0">
          <Check size={13} /> {msg}
        </div>
      )}

      <ListToolbar lv={lv} noun={meta.singular} selected={sel.count} filtered={pageFiltered}>
        <ListExportButton onClick={exportExcel} />
      </ListToolbar>
      <ListChips lv={lv} />

      {rows === null ? (
        <div className="flex-1 overflow-auto p-5 space-y-2">
          {[...Array(6)].map((_, i) => <div key={i} className="animate-pulse bg-stone-800 rounded h-10 w-full" />)}
        </div>
      ) : (
        <ListScroll lv={lv} empty={rows.length === 0
          ? `No ${titleLower} yet — create one with the New button.`
          : `No ${titleLower} match the current filters.`}>
          <table className={listTable}>
            <ListHead lv={lv} selection={sel.selection} trailing={1} />
            <tbody>
              {lv.rows.map(r => (
                <Fragment key={r.id}>
                  <tr className={`${listRow(sel.isSelected(r.id))} cursor-pointer`}
                    onClick={(e) => { if (!isRowClickOnControl(e.target)) setPeekId(r.id); }}>
                    <td className={listCheckCell}>
                      <input type="checkbox" checked={sel.isSelected(r.id)} onChange={() => sel.toggleOne(r.id)}
                        className={listCheckbox} aria-label={`Select ${r.docNumber ?? meta.singular}`} />
                    </td>
                    <td className="px-2 py-2">
                      <button onClick={() => openLinks(r.id)} className="inline-flex items-center gap-1.5 text-stone-300 hover:text-white">
                        {expanded === r.id ? <ChevronDown size={13} className="text-stone-600 shrink-0" /> : <ChevronRight size={13} className="text-stone-600 shrink-0" />}
                        <span className="font-mono text-[12px]">{r.docNumber}</span>
                      </button>
                    </td>
                    <td className="px-2 py-2 text-stone-200">{r.partyLabel || "—"}</td>
                    <td className="px-2 py-2 text-stone-400">{formatDate(r.issueDate)}</td>
                    {kind !== "estimates" && (
                      <td className="px-2 py-2 relative">
                        <button onClick={() => isPo ? setStageMenu(stageMenu === r.id ? null : r.id) : setConfirming(r)} className="text-left group"
                          title={isPo ? "Change stage" : "Record the customer's commitment and promised date"}>
                          <PoStageChip stageKey={stageKeyOf(r)} stages={stages} />
                          <div className="text-[10px] text-stone-500 mt-0.5 group-hover:text-stone-300">
                            {stageKeyOf(r) === "Rejected" && r.rejectReason ? r.rejectReason
                              : r.promisedDate ? `Promised ${formatDate(r.promisedDate)}` : r.expiryDate ? `Requested ${formatDate(r.expiryDate)}` : "No date yet"}
                            {r.partyRef && stageKeyOf(r) !== "Rejected" ? ` · ${r.partyRef}` : ""}
                          </div>
                        </button>
                        {isPo && stageMenu === r.id && (
                          <>
                            <div className="fixed inset-0 z-30" onClick={() => setStageMenu(null)} />
                            <div className="absolute left-2 top-full z-40 mt-1 w-56 rounded-lg border border-stone-700 bg-stone-900 py-1 shadow-xl text-[12px]">
                              {stageKeyOf(r) === "Rejected" ? (
                                <button onClick={() => { setStageMenu(null); reopenOrder(r); }} className="block w-full px-3 py-1.5 text-left text-stone-200 hover:bg-stone-800">Reopen order</button>
                              ) : (
                                <>
                                  <button onClick={() => { setStageMenu(null); setConfirming(r); }} className="block w-full px-3 py-1.5 text-left text-stone-200 hover:bg-stone-800">Confirmed… <span className="text-stone-500">needs supplier ref &amp; date</span></button>
                                  <button onClick={() => { setStageMenu(null); setRejecting(r); }} className="block w-full px-3 py-1.5 text-left text-stone-200 hover:bg-stone-800">Rejected… <span className="text-stone-500">needs a reason</span></button>
                                  <div className="my-1 border-t border-stone-800" />
                                  {[...stages.system.filter(s => isManuallySettable(s.key)), ...stages.custom].map(s => (
                                    <button key={s.key} onClick={() => setStage(r, s.key)} className="flex w-full items-center justify-between px-3 py-1.5 text-left text-stone-200 hover:bg-stone-800">
                                      {s.label}{r.manualStage === s.key && <Check size={12} className="text-emerald-400" />}
                                    </button>
                                  ))}
                                  {r.manualStage && <button onClick={() => setStage(r, null)} className="block w-full px-3 py-1.5 text-left text-stone-400 hover:bg-stone-800">Back to automatic</button>}
                                </>
                              )}
                              <div className="my-1 border-t border-stone-800" />
                              <button onClick={() => { setStageMenu(null); setManaging(true); }} className="flex w-full items-center gap-1.5 px-3 py-1.5 text-left text-stone-400 hover:bg-stone-800"><Settings2 size={12} /> Manage stages…</button>
                            </div>
                          </>
                        )}
                      </td>
                    )}
                    <td className={listMoneyCell}><span className="text-stone-200 text-[13px] font-medium">{fmt.money(r.total, r.currency ?? undefined)}</span></td>
                    <td className="px-2 py-2">
                      <div className="flex items-center gap-2">
                        <div className="flex-1 h-1.5 rounded-full bg-stone-800 overflow-hidden min-w-[60px]">
                          <div className={`h-full ${r.pct >= 100 ? "bg-emerald-500" : "bg-teal-500"}`} style={{ width: `${Math.min(100, r.pct)}%` }} />
                        </div>
                        <span className="text-[11px] text-stone-500 tabular-nums w-9 text-right">{r.pct}%</span>
                      </div>
                      {r.remainingNet > 0.005 && <div className="text-[10px] text-stone-600 mt-0.5">{money(r.remainingNet)} remaining</div>}
                    </td>
                    <td className="px-3 py-2 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-2">
                        {kind === "sales-orders" && (
                          <button onClick={() => setConfirming(r)} className="text-[11px] font-medium text-amber-400 hover:text-amber-300 inline-flex items-center gap-1" title="Commitment & promised dates"><CalendarCheck size={12} /> Confirm</button>
                        )}
                        {isPo && stageKeyOf(r) === "Created" && (
                          <button onClick={() => setSending([r.id])} className="text-[11px] font-semibold bg-primary hover:bg-primary-hover text-white rounded px-2 py-1 inline-flex items-center gap-1"><Send size={11} /> Send to supplier</button>
                        )}
                        {isPo && stageKeyOf(r) === "Sent" && (
                          <button onClick={() => setSending([r.id])} className="text-[11px] font-medium text-sky-400 hover:text-sky-300 inline-flex items-center gap-1" title="Email it again"><Send size={11} /> Resend</button>
                        )}
                        {kind === "sales-orders" && ediOn && (
                          <button onClick={() => setEdiFor(r)} className="text-[11px] font-medium text-cyan-400 hover:text-cyan-300 inline-flex items-center gap-1" title="Generate the X12 855 order acknowledgement for this order"><Send size={11} /> Acknowledge by EDI</button>
                        )}
                        {isPo && ediOn && stageKeyOf(r) !== "Rejected" && (
                          <button onClick={() => setEdiFor(r)} className="text-[11px] font-medium text-cyan-400 hover:text-cyan-300 inline-flex items-center gap-1" title="Generate the X12 850 for this order"><Send size={11} /> Send by EDI</button>
                        )}
                        {isPo && stageKeyOf(r) === "RevisionProposed" && (
                          <button onClick={() => setReviewing(r)} className="text-[11px] font-semibold bg-amber-600 hover:bg-amber-700 text-white rounded px-2 py-1">Review changes</button>
                        )}
                        {isPo && stageKeyOf(r) === "Rejected" && (
                          <button onClick={() => reopenOrder(r)} className="text-[11px] font-medium text-stone-300 hover:text-white">Reopen</button>
                        )}
                        {kind === "sales-orders" && (
                          <Link href={`/accounting/trade/sales-orders/${r.id}`} className="text-[11px] font-medium text-sky-400 hover:text-sky-300 inline-flex items-center gap-1" title="Track this order's progress"><Route size={12} /> Track</Link>
                        )}
                        {meta.fulfil ? (
                          <Link href={meta.fulfil} className="text-[11px] font-medium text-emerald-400 hover:text-emerald-300 inline-flex items-center gap-1">Fulfil in Shipping →</Link>
                        ) : r.status !== "Closed" ? may("bill") && (
                          <>
                            <button onClick={() => setModal(r)} disabled={busyId === r.id} className="text-[11px] font-medium text-teal-400 hover:text-teal-300 inline-flex items-center gap-1 disabled:opacity-50"><Layers size={12} /> Partial…</button>
                            <button onClick={() => invoiceFull(r.id)} disabled={busyId === r.id} className="text-[11px] font-medium bg-stone-800 hover:bg-stone-700 text-stone-200 rounded px-2 py-1 disabled:opacity-50">{meta.invoiceVerb} remaining</button>
                          </>
                        ) : (
                          <span className="text-[10px] font-medium border rounded-full px-2 py-0.5 bg-emerald-500/12 text-emerald-400 border-emerald-800/50">Fully {meta.billed.toLowerCase()}</span>
                        )}
                        <a href={`/api/print/pdf?kind=trade&id=${r.id}`}
                          className="p-1 rounded hover:bg-stone-700 text-stone-600 hover:text-stone-200" title={`Download ${meta.singular} PDF`}><Download size={12} /></a>
                        <a href={`/print/trade/${kind}/${r.id}`} target="_blank" rel="noopener noreferrer"
                          className="p-1 rounded hover:bg-stone-700 text-stone-600 hover:text-stone-200" title={`Print ${meta.singular} (browser print dialog)`}><Printer size={12} /></a>
                        <button onClick={() => del(r.id, r.docNumber ?? "")} disabled={busyId === r.id} className="p-1 rounded hover:bg-stone-700 text-stone-600 hover:text-rose-400 disabled:opacity-50" title={`Delete ${meta.singular}`}><Trash2 size={12} /></button>
                      </div>
                    </td>
                  </tr>
                  {expanded === r.id && (
                    <tr className="bg-stone-950/40 border-b border-stone-800/60">
                      <td colSpan={lv.columns.length + 2} className="px-3 py-2">
                        {kind !== "estimates" && (
                          <div className="mb-3">
                            <div className="text-[11px] uppercase tracking-wider text-stone-600 mb-1">Items</div>
                            <PoItemsPanel docId={r.id} kind={kind} currency={r.currency} canClose={isPo}
                              onChanged={m => { if (m) setMsg(m); load(); }} />
                          </div>
                        )}
                        <div className="text-[11px] uppercase tracking-wider text-stone-600 mb-1">Related transactions</div>
                        {!links[r.id] ? <div className="text-[12px] text-stone-500 inline-flex items-center gap-1"><Loader size={11} className="animate-spin" /> Loading…</div>
                          : links[r.id].length === 0 ? <div className="text-[12px] text-stone-600">No linked documents yet.</div>
                          : (
                            <div className="space-y-1">
                              {links[r.id].map((lk, i) => (
                                <div key={i} className="flex items-center gap-3 text-[12px]">
                                  <span className="text-stone-500 w-24">{lk.relation === "progress_invoice" ? "Invoiced" : lk.relation === "po_bill" ? "Billed" : lk.relation === "po_receipt" ? "Received" : lk.relation}</span>
                                  <span className="font-mono text-stone-300">{lk.docNumber}</span>
                                  <span className="text-stone-500">{lk.type}</span>
                                  <span className="text-stone-400">{lk.date}</span>
                                  <span className="tabular-nums text-stone-300 ml-auto">{money(lk.linkedAmount)}</span>
                                </div>
                              ))}
                            </div>
                          )}
                      </td>
                    </tr>
                  )}
                </Fragment>
              ))}
            </tbody>
            {lv.rows.length > 0 && <ListFoot lv={lv} noun={meta.singular} selectable trailing={1} />}
            {(() => {
              const p = peekId ? lv.rows.find(r => r.id === peekId) : null;
              if (!p) return null;
              return (
                <TxnPeek
                  title={`${meta.title.replace(/s$/, "")} ${p.docNumber ?? ""}`.trim()}
                  status={<Badge variant={p.status === "Closed" ? "green" : p.status === "Partial" ? "blue" : "neutral"} size="sm">{p.status}</Badge>}
                  headlineLabel="Total"
                  headline={fmt.money(p.total, p.currency ?? undefined)}
                  fields={[
                    { label: kind === "purchase-orders" ? "Supplier" : "Customer", value: p.partyLabel ?? "—" },
                    { label: "Date", value: formatDate(p.issueDate) },
                    ...(p.expiryDate ? [{ label: kind === "estimates" ? "Expires" : "Delivery date", value: formatDate(p.expiryDate) }] : []),
                    ...(kind === "estimates" ? [] : [{ label: "Confirmation", value: p.confirmation }]),
                    ...(p.partyRef ? [{ label: kind === "purchase-orders" ? "Supplier ref" : "Customer PO", value: p.partyRef }] : []),
                    { label: "Lines", value: p.lineCount },
                    { label: `${meta.billed} so far`, value: `${Math.round(p.pct)}%` },
                  ]}
                  actions={[{ label: "View document", href: `/print/trade/${kind}/${p.id}` }]}
                  onClose={() => setPeekId(null)}
                />
              );
            })()}
          </table>
        </ListScroll>
      )}

      {ediFor && <EdiSendDrawer po={ediFor as any} kind={kind === "sales-orders" ? EDI_SO_ACK : EDI_PO} onClose={() => { setEdiFor(null); load(); }} onChanged={m => setMsg(m)} />}
      {sending && <SendPoDrawer ids={sending} onClose={() => setSending(null)} onDone={m => { setSending(null); sel.clear(); setMsg(m); load(); }} />}
      {reviewing && <ReviewProposalDrawer docId={reviewing.id} onClose={() => setReviewing(null)} onDone={m => { setReviewing(null); setMsg(m); load(); }} />}
      {rejecting && <RejectPoDrawer docId={rejecting.id} docNumber={rejecting.docNumber} onClose={() => setRejecting(null)} onDone={m => { setRejecting(null); setMsg(m); load(); }} />}
      {managing && <ManageStagesDrawer stages={stages} onClose={() => setManaging(false)} onChanged={() => { reloadStages(); load(); }} />}
      {confirming && <ConfirmDrawer kind={kind} doc={confirming} onClose={() => setConfirming(null)} onDone={(m: string) => { setConfirming(null); setMsg(m); load(); }} />}
      {modal && <ProgressModal kind={kind} meta={meta} doc={modal} onClose={() => setModal(null)} onDone={(m: string) => { setModal(null); setMsg(m); load(); if (expanded === modal.id) openLinks(modal.id, true); }} />}
    </ListPage>
  );
}

function ProgressModal({ kind, meta, doc, onClose, onDone }: any) {
  const [lines, setLines] = useState<any[] | null>(null);
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const [pct, setPct] = useState("100");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  useEffect(() => {
    fetch(`/api/trade-documents/${kind}/${doc.id}/lines`).then(r => r.json()).then((ls: any[]) => {
      setLines(ls);
      const init: Record<string, string> = {};
      ls.forEach(l => { init[l.id] = l.remaining > 0 ? String(l.remaining) : "0"; });
      setAmounts(init);
    }).catch(() => setLines([]));
  }, [kind, doc.id]);

  function applyPct(p: string) {
    setPct(p);
    const f = Math.max(0, Math.min(100, Number(p) || 0)) / 100;
    const next: Record<string, string> = {};
    (lines ?? []).forEach(l => { next[l.id] = (Math.round(l.remaining * f * 100) / 100).toString(); });
    setAmounts(next);
  }

  const total = (lines ?? []).reduce((s, l) => s + (Number(amounts[l.id]) || 0), 0);

  async function submit() {
    setBusy(true); setErr("");
    try {
      const payload = { lines: (lines ?? []).map(l => ({ lineId: l.id, amount: Number(amounts[l.id]) || 0 })).filter(x => x.amount > 0) };
      if (payload.lines.length === 0) { setErr("Enter an amount to invoice."); return; }
      const res = await fetch(`/api/trade-documents/${kind}/${doc.id}/convert`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
      const d = await res.json();
      if (!res.ok) { setErr(d.error || "Failed"); return; }
      onDone(`Created ${meta.convertTo} ${d.docNumber ?? ""} · TXN-${String(d.txnNo ?? 0).padStart(6, "0")}${d.status === "Closed" ? " — fully invoiced." : ` — ${money(d.remainingNet)} still remaining.`}`);
    } finally { setBusy(false); }
  }

  const input = controlCompact + " text-right tabular-nums";
  return (
    <Drawer
      size="xl"
      onClose={onClose}
      title={`${meta.invoiceVerb} ${doc.docNumber}`}
      subtitle={`Choose how much of each line to ${meta.convertTo === "invoice" ? "invoice" : "bill"} now — the rest stays open for later.`}
      // The running total belongs beside the action, not under the last line:
      // on a document with many lines it is the figure you are deciding on, so
      // it stays in view while the table scrolls.
      footer={
        <div className="flex items-center justify-between gap-3">
          <div className="text-[13px] text-stone-300">This {meta.convertTo}: <span className="font-semibold text-white tabular-nums">{money(total)}</span> <span className="text-stone-600 text-[11px]">(before tax)</span></div>
          <div className="flex items-center gap-3">
            <button onClick={onClose} className="text-[13px] text-stone-500 hover:text-stone-300">Cancel</button>
            <button onClick={submit} disabled={busy} className="px-4 py-2 rounded-lg bg-primary hover:bg-primary-hover text-white text-[13px] font-semibold disabled:opacity-50 inline-flex items-center gap-2">
              {busy ? <Loader size={14} className="animate-spin" /> : <Check size={15} />} Create {meta.convertTo}
            </button>
          </div>
        </div>
      }
    >
          {err && <div className="mb-3 text-[12px] text-rose-400">{err}</div>}
          <div className="flex items-center gap-2 mb-3 text-[12px] text-stone-400">
            Quick fill:
            <input type="number" min="0" max="100" value={pct} onChange={e => applyPct(e.target.value)} className={`${controlCompact} w-16 text-right tabular-nums`} />% of remaining
            <button onClick={() => applyPct("100")} className="text-teal-400 hover:text-teal-300 ml-1">all</button>
          </div>
          {!lines ? <div className="text-[12px] text-stone-500 inline-flex items-center gap-1"><Loader size={12} className="animate-spin" /> Loading…</div> : (
            <table className="w-full text-[13px]">
              <thead>
                <tr className={tableHead}>
                  <th className="text-left py-2">Line</th>
                  <th className="text-right py-2 w-28">Remaining</th>
                  <th className="text-right py-2 w-32">{meta.invoiceVerb} now</th>
                </tr>
              </thead>
              <tbody>
                {lines.map(l => (
                  <tr key={l.id} className="border-b border-stone-800/50">
                    <td className="py-2 text-stone-200">{l.description || <span className="text-stone-600">(no description)</span>}</td>
                    <td className="py-2 text-right tabular-nums text-stone-400">{money(l.remaining)}</td>
                    <td className="py-2 text-right"><input type="number" step="0.01" min="0" max={l.remaining} value={amounts[l.id] ?? ""} onChange={e => setAmounts(a => ({ ...a, [l.id]: e.target.value }))} className={`${input} w-28`} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
    </Drawer>
  );
}

type ConfirmLine = {
  id: string; description: string | null; orderedBaseQty: number; receivedQty: number; closed: boolean;
  requestedDate: string | null; promisedDate: string | null; originalPromisedDate: string | null; promiseRevisions: number;
};

/**
 * Record the counterparty's side of an order (0114): their reference (the
 * supplier's confirmation no. / the customer's PO no.), whether it has been
 * sent and confirmed, and the date they committed to — one date for every
 * line, or per line when they split delivery. Delivery performance is
 * measured against these promises, and a moved promise is counted, never
 * silently overwritten.
 */
function ConfirmDrawer({ kind, doc, onClose, onDone }: { kind: Kind; doc: DocRow; onClose: () => void; onDone: (m: string) => void }) {
  const isPo = kind === "purchase-orders";
  const [lines, setLines] = useState<ConfirmLine[] | null>(null);
  const [partyRef, setPartyRef] = useState(doc.partyRef ?? "");
  const [status, setStatus] = useState<DocRow["confirmation"]>(doc.confirmation);
  const [allDate, setAllDate] = useState(doc.promisedDate ?? "");
  const [dates, setDates] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  useEffect(() => {
    fetch(`/api/trade-documents/${kind}/${doc.id}/lines`).then(r => r.json()).then((ls: ConfirmLine[]) => {
      setLines(Array.isArray(ls) ? ls : []);
      setDates(Object.fromEntries((Array.isArray(ls) ? ls : []).map(l => [l.id, l.promisedDate ?? ""])));
    }).catch(() => setLines([]));
  }, [kind, doc.id]);

  function applyAll(v: string) {
    setAllDate(v);
    if (v) setDates(d => Object.fromEntries(Object.keys(d).map(k => [k, v])));
  }

  async function save() {
    setBusy(true); setErr("");
    try {
      const body = {
        partyRef: partyRef.trim() || null,
        promisedDate: allDate || null,
        lines: (lines ?? []).map(l => ({ lineId: l.id, promisedDate: dates[l.id] || null })),
        markSent: status !== "Unconfirmed",
        confirmed: status === "Confirmed",
      };
      const res = await fetch(`/api/trade-documents/${kind}/${doc.id}/confirm`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) { setErr(d.error || "Could not save."); return; }
      onDone(`${doc.docNumber ?? ""} — ${d.status}${d.promiseChanges ? `, ${d.promiseChanges} promised date${d.promiseChanges === 1 ? "" : "s"} updated` : ""}.`);
    } finally { setBusy(false); }
  }

  const dateInput = `${controlInset} h-8 text-[12px]`;
  return (
    <Drawer size="xl" onClose={onClose}
      title={`${isPo ? "Supplier confirmation" : "Customer commitment"} · ${doc.docNumber ?? ""}`}
      subtitle={isPo ? "What the supplier confirmed, and when they promised to deliver." : "The customer's PO reference, and the date we committed to ship."}
      footer={<DrawerFooter saving={busy} onClose={onClose} onSave={save} saveLabel="Save" err={err} />}>
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mb-5">
        <Field label={isPo ? "Supplier's confirmation no." : "Customer's PO no."}>
          <input value={partyRef} onChange={e => setPartyRef(e.target.value)} maxLength={64} className={controlInset} placeholder={isPo ? "e.g. SO-88231" : "e.g. PO-4471"} />
        </Field>
        <Field label="Status" hint={status === "Confirmed" ? "Delivery is measured against the promised dates." : "Unconfirmed orders show on the follow-up list."}>
          <SelectField inset value={status} onChange={e => setStatus(e.target.value as DocRow["confirmation"])}>
            <option value="Unconfirmed">Not sent</option>
            <option value="Sent">Sent — awaiting confirmation</option>
            <option value="Confirmed">Confirmed</option>
          </SelectField>
        </Field>
        <Field label="Promised date (all lines)" hint="Set per line below when delivery is split.">
          <input type="date" value={allDate} onChange={e => applyAll(e.target.value)} className={controlInset} />
        </Field>
      </div>
      {!lines ? <div className="text-[12px] text-stone-500 inline-flex items-center gap-1"><Loader size={12} className="animate-spin" /> Loading…</div> : (
        <table className="w-full text-[13px]">
          <thead>
            <tr className={tableHead}>
              <th className="text-left py-2">Line</th>
              <th className="text-right py-2 w-24">{isPo ? "Received" : "Shipped"}</th>
              <th className="text-left py-2 w-28 pl-3">Requested</th>
              <th className="text-left py-2 w-40">Promised</th>
              <th className="text-left py-2 w-32">First promise</th>
            </tr>
          </thead>
          <tbody>
            {lines.map(l => (
              <tr key={l.id} className="border-b border-stone-800/50">
                <td className="py-2 text-stone-200">{l.description || <span className="text-stone-600">(no description)</span>}{l.closed && <span className="ml-2 text-[10px] text-stone-500">closed</span>}</td>
                <td className="py-2 text-right tabular-nums text-stone-400">{l.receivedQty} / {l.orderedBaseQty}</td>
                <td className="py-2 pl-3 text-stone-400">{l.requestedDate ? formatDate(l.requestedDate) : "—"}</td>
                <td className="py-2"><input type="date" value={dates[l.id] ?? ""} onChange={e => setDates(d => ({ ...d, [l.id]: e.target.value }))} className={dateInput} /></td>
                <td className="py-2 text-[12px] text-stone-500">
                  {l.originalPromisedDate ? formatDate(l.originalPromisedDate) : "—"}
                  {l.promiseRevisions > 0 && <span className="ml-1 text-amber-400" title="Times the promised date has moved">· moved {l.promiseRevisions}×</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Drawer>
  );
}
