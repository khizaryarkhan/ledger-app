"use client";

/** Colour approvals: every shade a customer has said yes to, on which fabric, and with which formula. */

import { useEffect, useMemo, useState } from "react";
import { ExternalLink, Loader2, BadgeCheck, QrCode } from "lucide-react";
import { EmptyState, Toast } from "@/components/ui";
import { ListChips, ListFoot, ListHead, ListPage, ListPageHeader, ListScroll, ListToolbar, listRow, listTable, useListView, type ListColumn } from "@/components/list-view";
import { ListFilterBar, RowMenu, RowOpen, openRow } from "@/components/row-actions";
import { ShadeName } from "@/components/shade-name";
import { ApprovalDrawer } from "@/components/colour-approvals/drawer";
import { formatDateShort } from "@/lib/format";
import { matches } from "@/lib/dyeing/batch-list";
import type { ApprovalRow } from "@/lib/dyeing/lab-dips-server";

type Tab = "current" | "withdrawn";
const TABS: { key: Tab; label: string }[] = [{ key: "current", label: "Current" }, { key: "withdrawn", label: "Withdrawn" }];
const tabOf = (a: ApprovalRow): Tab => (a.withdrawnOn ? "withdrawn" : "current");

export function ColourApprovals() {
  const [rows, setRows] = useState<ApprovalRow[] | null>(null);
  const [canWithdraw, setCanWithdraw] = useState(false);
  const [tab, setTab] = useState<Tab>("current");
  const [q, setQ] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const [err, setErr] = useState("");
  const [toast, setToast] = useState<{ message: string; type: string } | null>(null);

  async function load() {
    const res = await fetch("/api/customer-stock/colour-approvals").catch(() => null), d = await res?.json().catch(() => null);
    if (!res?.ok || !d?.approvals) return setErr(d?.error || "Could not load the colour approvals");
    setErr(""); setRows(d.approvals); setCanWithdraw(!!d.canWithdraw);
  }
  useEffect(() => { load(); }, []);

  const found = useMemo(() => (rows ?? []).filter(a => matches(q, [a.approvalNo, a.partyName, a.shade, a.colourRef, a.fabric, a.formula, ...a.covers.map(c => c.name)])), [rows, q]);
  const shown = useMemo(() => found.filter(a => tabOf(a) === tab), [found, tab]);
  const COLS = useMemo<ListColumn<ApprovalRow>[]>(() => [
    { key: "no", label: "Approval", sort: a => a.approvalNo, filter: { kind: "text", value: a => a.approvalNo } },
    { key: "customer", label: "Customer", sort: a => a.partyName, filter: { kind: "multi", value: a => a.partyName } },
    { key: "shade", label: "Colour", sort: a => a.shade, filter: { kind: "text", value: a => `${a.shade} ${a.colourRef ?? ""}` } },
    { key: "fabric", label: "Fabric", sort: a => a.fabric, filter: { kind: "multi", value: a => a.fabric } },
    { key: "formula", label: "Formula", sort: a => a.formula },
    { key: "on", label: "Approved on", sort: a => a.approvedOn, descFirst: true },
  ], []);
  const view = useListView(shown, COLS, { storageKey: "colour-approvals", defaultSort: "on" });
  const row = rows?.find(a => a.id === open);

  return (
    <ListPage>
      <ListPageHeader title="Colour approvals" subtitle="Every colour a customer has approved, the fabrics it holds for, and the formula behind it." />
      {!rows ? (err ? <p className="px-6 py-4 text-[13px] text-rose-400">{err}</p>
        : <div className="flex items-center gap-2 text-[13px] text-stone-500 py-10 justify-center"><Loader2 size={15} className="animate-spin" /> Loading…</div>
      ) : !rows.length ? (
        <div className="p-6"><EmptyState icon={BadgeCheck} title="No colours approved yet" description="When a customer approves a lab dip, open its sample and record the answer. The approval appears here by itself." /></div>
      ) : (
        <>
          {err && <p className="px-6 py-2 text-[13px] text-rose-400">{err}</p>}
          <ListFilterBar label="Approvals to show" tabs={TABS.map(x => ({ ...x, count: found.filter(a => tabOf(a) === x.key).length }))} value={tab} onChange={setTab} q={q} onSearch={setQ} placeholder="Search approval, customer, colour…" />
          <ListToolbar lv={view} noun="approval" filtered={!!q.trim()} />
          <ListChips lv={view} />
          <ListScroll lv={view} empty="No approvals here. Try the other tab, or clear the search and filters.">
            <table className={listTable}>
              <ListHead lv={view} trailing={1} />
              <tbody>
                {view.rows.map(a => (
                  <tr key={a.id} className={`${listRow()} cursor-pointer`} onClick={e => openRow(e, () => setOpen(a.id))}>
                    <td className="px-2 py-2"><RowOpen onOpen={() => setOpen(a.id)}>{a.approvalNo}</RowOpen></td>
                    <td className="px-2 py-2 text-stone-200">{a.partyName}</td>
                    <td className="px-2 py-2 text-stone-300"><ShadeName name={a.shade} colour={a.colour} depth={a.depth} />{a.colourRef && <div className="text-[11px] text-stone-500">{a.colourRef}</div>}</td>
                    <td className="px-2 py-2 text-stone-300">{a.fabric}{a.covers.length > 0 && <div className="text-[11px] text-stone-500">and {a.covers.map(c => c.name).join(", ")}</div>}</td>
                    <td className="px-2 py-2 text-stone-300">{a.formula}</td>
                    <td className="px-2 py-2 text-stone-400 whitespace-nowrap">{formatDateShort(a.approvedOn)}</td>
                    <td className="px-2 py-2"><div className="flex justify-end"><RowMenu label={a.approvalNo} items={[{ label: "Open approval", icon: ExternalLink, onClick: () => setOpen(a.id) }, !a.withdrawnOn && { label: "Print the card", icon: QrCode, href: `/print/approval-card/${a.id}` }]} /></div></td>
                  </tr>
                ))}
              </tbody>
              {view.rows.length > 0 && <ListFoot lv={view} noun="approval" trailing={1} />}
            </table>
          </ListScroll>
        </>
      )}
      {row && <ApprovalDrawer key={row.id} approval={row} canWithdraw={canWithdraw} onClose={() => setOpen(null)} onDone={m => { setOpen(null); setToast({ message: m, type: "success" }); load(); }} />}
      <Toast toast={toast} onClose={() => setToast(null)} />
    </ListPage>
  );
}
