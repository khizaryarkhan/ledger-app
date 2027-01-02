"use client";

/**
 * Formulas: every version of each. A new colour gets its formula from an approved lab dip; an old recipe is typed in from paper.
 * Only an approved formula can be put on a machine batch.
 */

import { useEffect, useMemo, useState } from "react";
import { CopyPlus, FlaskConical, PencilLine, Plus, Archive, RefreshCw } from "lucide-react";
import {
  useListView, ListPage, ListPageHeader, ListToolbar, ListChips, ListScroll, ListHead, ListFoot,
  listTable, listRow, type ListColumn,
} from "@/components/list-view";
import { ListFilterBar, RowMenu, RowOpen, openRow } from "@/components/row-actions";
import { useIsAdmin } from "@/components/use-is-admin";
import { matches } from "@/lib/dyeing/batch-list";
import { formulaStep, type FormulaTab } from "@/lib/dyeing/list-steps";
import { askConfirm } from "@/lib/dialogs";
import { useJob } from "@/components/use-job";
import { Button, Toast } from "@/components/ui";
import { SetsDrawer } from "@/components/chemical-sets/sets-drawer";
import { FormulaDrawer } from "@/components/formulas/formula-drawer";
import { formatDate } from "@/lib/format";
import { kindOf } from "@/lib/inventory/item-kinds";

type Row = {
  id: string; code: string; version: number; name: string; status: string; partyName: string | null; reference: string | null;
  fromDip: boolean; lineCount: number; trialCount: number; latestTrial: string | null; loadCount: number; approvedAt: string | null;
};
const STATUS_TONE: Record<string, string> = { Draft: "text-stone-300", Trial: "text-sky-400", Approved: "text-emerald-400", Retired: "text-stone-500" };
const cameFrom = (r: Row) => (r.fromDip ? "Lab dip" : "Typed in");

export function FormulaRegister() {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [items, setItems] = useState<{ id: string; name: string; baseUom: string | null; category: string | null }[]>([]);
  const [parties, setParties] = useState<{ id: string; name: string }[]>([]);
  const [open, setOpen] = useState<string | "new" | null>(null);
  // Admins, and the person whose job is the lab: it keeps the formulas.
  const { job, may } = useJob();
  const admin = useIsAdmin(), isAdmin = admin || !!job?.includes("lab");
  const [atTrials, setAtTrials] = useState(false);   // the drawer opens at its trials
  const [tab, setTab] = useState<FormulaTab>("all");
  const [q, setQ] = useState("");
  const [toast, setToast] = useState<any>(null);
  const [sets, setSets] = useState(false);

  async function load() {
    const r = await fetch("/api/production/formulas");
    const d = await r.json().catch(() => []);
    setRows(Array.isArray(d) ? d : []);
  }
  useEffect(() => {
    load();
    const asked = new URLSearchParams(window.location.search).get("open");   // linked from a colour approval
    if (asked) { window.history.replaceState(null, "", window.location.pathname); setOpen(asked); }
    fetch("/api/inventory/items").then(r => r.json()).then(d => setItems(Array.isArray(d) ? d.filter((i: any) => kindOf(i.productType).tracked && i.status !== "Inactive").map((i: any) => ({ id: i.id, name: i.name, baseUom: i.baseUom ?? null, category: i.category ?? null })) : [])).catch(() => {});
    fetch("/api/customers").then(r => r.json()).then(d => setParties(Array.isArray(d) ? d.map((p: any) => ({ id: p.id, name: p.name })).sort((a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name)) : [])).catch(() => {});
  }, []);

  const show = (id: string, trials = false) => { setAtTrials(trials); setOpen(id); };
  async function post(url: string, body: unknown, done: (d: any) => string) {
    const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) { setToast({ message: d?.error || "That did not work.", type: "error" }); return null; }
    setToast({ message: done(d), type: "success" }); load();
    return d;
  }
  const nameOf = (r: Row) => `${r.code} v${r.version}`;
  async function approve(r: Row) {
    if (!await askConfirm(`Approve ${nameOf(r)} · ${r.name}? It can then go on batches, and can only be changed by a new version.`)) return;
    post(`/api/production/formulas/${r.id}/status`, { status: "Approved" }, () => `${nameOf(r)} approved`);
  }
  async function retire(r: Row) {
    if (!await askConfirm(`Stop using ${nameOf(r)}? It can no longer be put on a batch.`)) return;
    post(`/api/production/formulas/${r.id}/status`, { status: "Retired" }, () => `${nameOf(r)} retired`);
  }
  async function newVersion(r: Row) {
    const d = await post(`/api/production/formulas/${r.id}/version`, {}, x => `Version ${x.version} created as a draft`);
    if (d) show(d.id);
  }

  const list = rows ?? [];
  const found = useMemo(() => (rows ?? []).filter(r => matches(q, [r.code, r.name, r.partyName, r.reference])), [rows, q]);
  const shown = useMemo(() => found.filter(r => tab === "all" || r.status === tab), [found, tab]);
  const tabs = ([["all", "All"], ["Draft", "Draft"], ["Trial", "On trial"], ["Approved", "Approved"], ["Retired", "Retired"]] as [FormulaTab, string][])
    .map(([key, label]): { key: FormulaTab; label: string; count: number } => ({ key, label, count: found.filter(r => key === "all" || r.status === key).length }));
  const COLS = useMemo<ListColumn<Row>[]>(() => [
    { key: "code", label: "Formula", sort: r => r.code, filter: { kind: "text", value: r => `${r.code} ${r.name}` } },
    { key: "version", label: "Version", align: "right", sort: r => r.version },
    { key: "customer", label: "Customer", sort: r => r.partyName ?? "", filter: { kind: "multi", value: r => r.partyName ?? "Any customer" } },
    { key: "reference", label: "Reference", sort: r => r.reference ?? "", filter: { kind: "text", value: r => r.reference ?? "" } },
    { key: "lines", label: "Ingredients", align: "right", sort: r => r.lineCount },
    { key: "from", label: "Came from", sort: r => cameFrom(r), filter: { kind: "multi", value: r => cameFrom(r) } },
    { key: "loads", label: "On batches", align: "right", sort: r => r.loadCount },
    { key: "status", label: "Status", sort: r => r.status, filter: { kind: "multi", value: r => r.status } },
  ], []);
  const lv = useListView(shown, COLS, { storageKey: "formulas", defaultSort: "code" });

  return (
    <ListPage>
      <ListPageHeader title="Formulas" subtitle="When a customer approves a lab dip, its formula appears here by itself.">
        <button onClick={load} className="p-2 rounded-lg hover:bg-stone-800 text-stone-500" title="Refresh"><RefreshCw size={15} className={rows === null ? "animate-spin" : ""} /></button>
        {may("lab") && <Button variant="secondary" icon={FlaskConical} onClick={() => setSets(true)}>Lab standards</Button>}
        {isAdmin && <Button variant="secondary" icon={Plus} onClick={() => { setAtTrials(false); setOpen("new"); }}>Type in an old recipe</Button>}
      </ListPageHeader>

      {rows === null ? <p className="px-4 py-8 text-center text-[13px] text-stone-500">Loading…</p> : (
        <>
          <ListFilterBar label="Formulas to show" tabs={tabs} value={tab} onChange={setTab} q={q} onSearch={setQ} placeholder="Search formula, customer…" />
          <ListToolbar lv={lv} noun="formula" plural="formulas" filtered={!!q.trim()} />
          <ListChips lv={lv} />
          <ListScroll lv={lv} empty={list.length === 0 ? "No formulas yet. Dye a lab dip from a sample: when the customer approves it, its formula appears here. To bring in a recipe from paper, press Type in an old recipe." : "No formulas here. Try another tab, or clear the search and filters."}>
            <table className={listTable}>
              <ListHead lv={lv} trailing={1} />
              <tbody>
                {lv.rows.map(r => {
                  const next = formulaStep(r);
                  const step = next?.action === "approve" && !isAdmin ? null : next;
                  return (
                  <tr key={r.id} onClick={e => openRow(e, () => show(r.id))} className={`${listRow()} cursor-pointer`}>
                    <td className="px-2 py-2"><RowOpen onOpen={() => show(r.id)}>{r.code}</RowOpen> <span className="text-stone-100 font-medium">{r.name}</span></td>
                    <td className="px-2 py-2 text-right tabular-nums text-stone-400">v{r.version}</td>
                    <td className="px-2 py-2 text-stone-400">{r.partyName ?? <span className="text-stone-600">Any customer</span>}</td>
                    <td className="px-2 py-2 text-stone-400">{r.reference ?? "—"}</td>
                    <td className="px-2 py-2 text-right tabular-nums text-stone-300">{r.lineCount}</td>
                    <td className="px-2 py-2 text-stone-400">{cameFrom(r)}</td>
                    <td className="px-2 py-2 text-right tabular-nums text-stone-400">{r.loadCount || "—"}</td>
                    <td className={`px-2 py-2 ${STATUS_TONE[r.status] ?? ""}`}>{r.status}{r.status === "Approved" && r.approvedAt ? <span className="text-stone-500"> · {formatDate(r.approvedAt.slice(0, 10))}</span> : null}</td>
                    <td className="px-2 py-2">
                      <div className="flex justify-end items-center gap-1.5 whitespace-nowrap">
                        {step && <Button size="sm" variant="secondary" onClick={() => (step.action === "approve" ? approve(r) : show(r.id, true))}>{step.label}</Button>}
                        <RowMenu label={nameOf(r)} items={[
                          { label: isAdmin && (r.status === "Draft" || r.status === "Trial") ? "Edit formula" : "Open formula", icon: PencilLine, onClick: () => show(r.id) },
                          r.trialCount > 0 && { label: "Its lab dips", icon: FlaskConical, onClick: () => show(r.id, true) },
                          isAdmin && { label: "New version", icon: CopyPlus, onClick: () => newVersion(r) },
                          isAdmin && r.status !== "Retired" && { label: "Stop using it", icon: Archive, danger: true, onClick: () => retire(r) },
                        ]} />
                      </div>
                    </td>
                  </tr>
                  );
                })}
              </tbody>
              {lv.rows.length > 0 && <ListFoot lv={lv} noun="formula" plural="formulas" trailing={1} />}
            </table>
          </ListScroll>
        </>
      )}

      {open && <FormulaDrawer id={open === "new" ? null : open} atTrials={atTrials} mayEdit={isAdmin} items={items} parties={parties} onClose={() => { setOpen(null); load(); }}
        onChanged={(message, openId) => {
          load();
          if (message) setToast({ message, type: "success" });
          setAtTrials(false); setOpen(openId ?? null);
        }} />}
      {sets && <SetsDrawer onClose={() => setSets(false)} />}
      <Toast toast={toast} onClose={() => setToast(null)} />
    </ListPage>
  );
}
