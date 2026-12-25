"use client";

/**
 * Loss claims: compensation owed to a customer when the process loss on their goods goes above the tolerance agreed with them. A claim
 * is about one customer lot. It is only a record until an amount is agreed and an admin issues the credit note, which is an ordinary
 * credit note. A claim can be waived (the customer accepts the loss) or withdrawn.
 */

import { useEffect, useMemo, useState } from "react";
import { Ban, ExternalLink, HandCoins, Plus, ReceiptText, RefreshCw, RotateCcw } from "lucide-react";
import {
  useListView, ListPage, ListPageHeader, ListToolbar, ListChips, ListScroll, ListHead, ListFoot,
  listTable, listRow, listNumCell, type ListColumn,
} from "@/components/list-view";
import { ListFilterBar, RowMenu, RowOpen, openRow } from "@/components/row-actions";
import { useIsAdmin } from "@/components/use-is-admin";
import { matches } from "@/lib/dyeing/batch-list";
import { claimStep, claimTab, type ClaimTab } from "@/lib/dyeing/list-steps";
import { askConfirm } from "@/lib/dialogs";
import { Button, Toast } from "@/components/ui";
import { Drawer, th, t } from "@/components/form-kit";
import { ClaimDrawer, type Claim } from "@/components/customer-stock/claim-drawer";
import { fmt, formatDate } from "@/lib/format";

const TONE: Record<string, string> = { Open: "text-stone-300", Agreed: "text-sky-400", Waived: "text-stone-500", Withdrawn: "text-stone-600 line-through", Credited: "text-emerald-400" };
type Cand = { lotId: string; lotNo: string | null; sourceLotNo: string | null; itemName: string; uom: string | null; ownerName: string | null; loadedQty: number; lossQty: number; lossPct: number | null; tolerancePct: number | null; abnormalQty: number };

export function ClaimsRegister() {
  const [rows, setRows] = useState<Claim[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [raising, setRaising] = useState(false);
  const [toast, setToast] = useState<any>(null);
  async function load() {
    const r = await fetch("/api/customer-stock/claims");
    const d = await r.json().catch(() => []);
    setRows(Array.isArray(d) ? d : []);
  }
  useEffect(() => { load(); }, []);

  const isAdmin = useIsAdmin();
  const [tab, setTab] = useState<ClaimTab>("all");
  const [q, setQ] = useState("");
  async function setStatus(r: Claim, status: string, ask: string, done: string) {
    if (ask && !await askConfirm(ask)) return;
    const res = await fetch(`/api/customer-stock/claims/${r.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ status }) });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) { setToast({ message: d?.error || "That did not work.", type: "error" }); return; }
    setToast({ message: `${r.claimNo} ${done}`, type: "success" }); load();
  }

  const list = rows ?? [];
  const found = useMemo(() => (rows ?? []).filter(r => matches(q, [r.claimNo, r.partyName, r.lotNo, r.sourceLotNo, r.itemName, r.note])), [rows, q]);
  const shown = useMemo(() => found.filter(r => tab === "all" || claimTab(r.status) === tab), [found, tab]);
  const tabs = ([["all", "All"], ["Open", "To agree"], ["Agreed", "To credit"], ["settled", "Settled"]] as [ClaimTab, string][])
    .map(([key, label]): { key: ClaimTab; label: string; count: number } => ({ key, label, count: found.filter(r => key === "all" || claimTab(r.status) === key).length }));
  const COLS = useMemo<ListColumn<Claim>[]>(() => [
    { key: "no", label: "Claim", sort: r => r.claimNo, filter: { kind: "text", value: r => r.claimNo ?? "" } },
    { key: "customer", label: "Customer", sort: r => r.partyName ?? "", filter: { kind: "multi", value: r => r.partyName ?? "" } },
    { key: "lot", label: "Lot", sort: r => r.lotNo, filter: { kind: "text", value: r => `${r.lotNo ?? ""} ${r.sourceLotNo ?? ""}` } },
    { key: "item", label: "Item", sort: r => r.itemName ?? "", filter: { kind: "multi", value: r => r.itemName ?? "" } },
    { key: "over", label: "Above tolerance", align: "right", sort: r => r.abnormalQty, descFirst: true },
    { key: "amount", label: "Agreed amount", align: "right", sort: r => r.amount ?? -1, sum: r => (r.status === "Withdrawn" ? 0 : r.amount ?? 0), sumFormat: n => fmt.num2(n) },
    { key: "raised", label: "Raised", sort: r => String(r.createdAt), descFirst: true },
    { key: "status", label: "Status", sort: r => r.status, filter: { kind: "multi", value: r => r.status } },
  ], []);
  const lv = useListView(shown, COLS, { storageKey: "loss-claims", defaultSort: "raised" });
  const current = list.find(r => r.id === open) ?? null;

  return (
    <ListPage>
      <ListPageHeader title="Loss claims" subtitle="Compensation for process loss above the tolerance agreed with a customer. A claim is only a record until you agree an amount and issue the credit note; a customer can also accept the loss (waive).">
        <button onClick={load} className="p-2 rounded-lg hover:bg-stone-800 text-stone-500" title="Refresh"><RefreshCw size={15} className={rows === null ? "animate-spin" : ""} /></button>
        <Button icon={Plus} onClick={() => setRaising(true)}>Raise a claim</Button>
      </ListPageHeader>
      {rows === null ? <p className="px-4 py-8 text-center text-[13px] text-stone-500">Loading…</p> : (
        <>
          <ListFilterBar label="Claims to show" tabs={tabs} value={tab} onChange={setTab} q={q} onSearch={setQ} placeholder="Search claim, customer, lot…" />
          <ListToolbar lv={lv} noun="claim" filtered={!!q.trim()} />
          <ListChips lv={lv} />
          <ListScroll lv={lv} empty={list.length === 0 ? "No claims yet. When a customer's lot loses more than its tolerance, raise a claim for it here." : "No claims here. Try another tab, or clear the search and filters."}>
            <table className={listTable}>
              <ListHead lv={lv} trailing={1} />
              <tbody>
                {lv.rows.map(r => (
                  <tr key={r.id} onClick={e => openRow(e, () => setOpen(r.id))} className={`${listRow()} cursor-pointer`}>
                    <td className="px-2 py-2"><RowOpen onOpen={() => setOpen(r.id)}>{r.claimNo ?? "Claim"}</RowOpen></td>
                    <td className="px-2 py-2 text-stone-300">{r.partyName}</td>
                    <td className="px-2 py-2"><span className="text-stone-200">{r.sourceLotNo ?? "—"}</span> <span className="text-[12px] text-stone-500">{r.lotNo}</span></td>
                    <td className="px-2 py-2 text-stone-400">{r.itemName}</td>
                    <td className={`${listNumCell} text-amber-400`}>{fmt.qty(r.abnormalQty)} {r.uom ?? ""}{r.drift === "more" || r.drift === "less" ? <div className="text-[11px] text-stone-500">now {fmt.qty(r.nowAbnormalQty ?? 0)}</div> : null}</td>
                    <td className={`${listNumCell} text-stone-200`}>{r.amount == null ? "—" : fmt.num2(r.amount)}</td>
                    <td className="px-2 py-2 text-stone-400">{formatDate(String(r.createdAt).slice(0, 10))}</td>
                    <td className={`px-2 py-2 ${TONE[r.status] ?? ""}`}>{r.status}</td>
                    <td className="px-2 py-2">
                      <div className="flex justify-end items-center gap-1.5 whitespace-nowrap">
                        {isAdmin && claimStep(r.status) && <Button size="sm" variant="secondary" onClick={() => setOpen(r.id)}>{claimStep(r.status)}</Button>}
                        <RowMenu label={r.claimNo ?? "this claim"} items={[
                          { label: "Open claim", icon: ExternalLink, onClick: () => setOpen(r.id) },
                          !!r.creditEntryId && { label: "Open credit note", icon: ReceiptText, href: `/accounting/transactions/${r.creditEntryId}` },
                          isAdmin && claimStep(r.status) && { label: "Customer accepts the loss", icon: HandCoins, onClick: () => setStatus(r, "Waived", `Waive ${r.claimNo}? This records that the customer accepts the loss.`, "waived") },
                          isAdmin && (r.status === "Agreed" || r.status === "Waived") && { label: "Reopen", icon: RotateCcw, onClick: () => setStatus(r, "Open", "", "reopened") },
                          isAdmin && (claimStep(r.status) || r.status === "Waived") && { label: "Withdraw claim", icon: Ban, danger: true, onClick: () => setStatus(r, "Withdrawn", `Withdraw ${r.claimNo}? The lot can be claimed again later.`, "withdrawn") },
                        ]} />
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
              {lv.rows.length > 0 && <ListFoot lv={lv} noun="claim" trailing={1} />}
            </table>
          </ListScroll>
        </>
      )}
      {current && <ClaimDrawer claim={current} onClose={() => setOpen(null)} onChanged={msg => { setOpen(null); setToast({ message: msg, type: "success" }); load(); }} />}
      {raising && <RaiseDrawer onClose={() => setRaising(false)} onDone={msg => { setRaising(false); setToast({ message: msg, type: "success" }); load(); }} />}
      <Toast toast={toast} onClose={() => setToast(null)} />
    </ListPage>
  );
}

function RaiseDrawer({ onClose, onDone }: { onClose: () => void; onDone: (message: string) => void }) {
  const [cands, setCands] = useState<Cand[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => {
    fetch("/api/customer-stock/claims?candidates=1").then(r => r.json()).then(d => setCands(Array.isArray(d) ? d : [])).catch(() => setCands([]));
  }, []);
  async function raise(c: Cand) {
    setErr(null); setBusy(c.lotId);
    const r = await fetch("/api/customer-stock/claims", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ lotId: c.lotId }) });
    const d = await r.json().catch(() => ({}));
    setBusy(null);
    if (!r.ok) { setErr(d?.error || "Could not raise the claim."); return; }
    onDone(`${d.claimNo} raised for ${fmt.qty(d.abnormalQty)} ${c.uom ?? ""} above tolerance`);
  }
  return (
    <Drawer title="Raise a claim" size="2xl" onClose={onClose} subtitle="Customer lots whose process loss is above the tolerance and that have no claim yet."
      footer={<div className="flex items-center justify-between gap-3 px-5 py-3"><span className="text-[12px] text-rose-400">{err}</span><Button variant="ghost" onClick={onClose}>Close</Button></div>}>
      {cands === null ? <p className="text-[13px] text-stone-500">Loading…</p> : cands.length === 0 ? (
        <p className={t.secondary}>No lot is above its tolerance. Loss counts once a batch is finished, and a customer needs a loss tolerance (Machine batches, Loss tolerance).</p>
      ) : (
        <div className="rounded-lg border border-stone-800 overflow-hidden">
          <table className="w-full text-[12px]">
            <thead><tr className="border-b border-stone-800"><th className={th}>Customer</th><th className={th}>Lot</th><th className={`${th} text-right`}>Loaded</th><th className={`${th} text-right`}>Lost</th><th className={`${th} text-right`}>Tolerance</th><th className={`${th} text-right`}>Above</th><th className="w-24" /></tr></thead>
            <tbody>
              {cands.map(c => (
                <tr key={c.lotId} className="border-b border-stone-800/60 last:border-0">
                  <td className="px-2.5 py-1.5 text-stone-200">{c.ownerName}</td>
                  <td className="px-2.5 py-1.5"><span className="text-stone-200">{c.sourceLotNo ?? "—"}</span> <span className="text-stone-500">{c.lotNo}</span><div className="text-stone-500">{c.itemName}</div></td>
                  <td className="px-2.5 py-1.5 text-right tabular-nums text-stone-300">{fmt.qty(c.loadedQty)}</td>
                  <td className="px-2.5 py-1.5 text-right tabular-nums text-stone-300">{fmt.qty(c.lossQty)}{c.lossPct != null ? ` (${fmt.qty(c.lossPct)} %)` : ""}</td>
                  <td className="px-2.5 py-1.5 text-right tabular-nums text-stone-400">{c.tolerancePct == null ? "—" : `${fmt.qty(c.tolerancePct)} %`}</td>
                  <td className="px-2.5 py-1.5 text-right tabular-nums text-amber-400">{fmt.qty(c.abnormalQty)} {c.uom ?? ""}</td>
                  <td className="px-1"><Button disabled={busy !== null} onClick={() => raise(c)}>{busy === c.lotId ? "…" : "Raise"}</Button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Drawer>
  );
}
