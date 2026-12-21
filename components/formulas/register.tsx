"use client";

/**
 * Formulas: the ingredient lists a load is treated with, every version of each, with the customer's trial answers.
 * Only an approved formula can be put on a machine load. Neutral by design: a dye recipe, a coating mix, a seasoning blend.
 */

import { useEffect, useMemo, useState } from "react";
import { Plus, RefreshCw } from "lucide-react";
import {
  useListView, ListPage, ListPageHeader, ListToolbar, ListChips, ListScroll, ListHead, ListFoot,
  listTable, listRow, type ListColumn,
} from "@/components/list-view";
import { Button, Toast } from "@/components/ui";
import { FormulaDrawer } from "@/components/formulas/formula-drawer";
import { formatDate } from "@/lib/format";
import { kindOf } from "@/lib/inventory/item-kinds";

type Row = {
  id: string; code: string; version: number; name: string; status: string; partyName: string | null; reference: string | null;
  lineCount: number; trialCount: number; latestTrial: string | null; loadCount: number; approvedAt: string | null;
};
const STATUS_TONE: Record<string, string> = { Draft: "text-stone-300", Trial: "text-sky-400", Approved: "text-emerald-400", Retired: "text-stone-500" };
const TRIAL_TONE: Record<string, string> = { Pending: "text-stone-400", Approved: "text-emerald-400", Adjust: "text-amber-400", Rejected: "text-rose-400" };

export function FormulaRegister() {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [items, setItems] = useState<{ id: string; name: string; baseUom: string | null }[]>([]);
  const [parties, setParties] = useState<{ id: string; name: string }[]>([]);
  const [open, setOpen] = useState<string | "new" | null>(null);
  const [toast, setToast] = useState<any>(null);

  async function load() {
    const r = await fetch("/api/production/formulas");
    const d = await r.json().catch(() => []);
    setRows(Array.isArray(d) ? d : []);
  }
  useEffect(() => {
    load();
    fetch("/api/inventory/items").then(r => r.json()).then(d => setItems(Array.isArray(d) ? d.filter((i: any) => kindOf(i.productType).tracked && i.status !== "Inactive").map((i: any) => ({ id: i.id, name: i.name, baseUom: i.baseUom ?? null })) : [])).catch(() => {});
    fetch("/api/customers").then(r => r.json()).then(d => setParties(Array.isArray(d) ? d.map((p: any) => ({ id: p.id, name: p.name })).sort((a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name)) : [])).catch(() => {});
  }, []);

  const list = rows ?? [];
  const COLS = useMemo<ListColumn<Row>[]>(() => [
    { key: "code", label: "Formula", sort: r => r.code, filter: { kind: "text", value: r => `${r.code} ${r.name}` } },
    { key: "version", label: "Version", align: "right", sort: r => r.version },
    { key: "customer", label: "Customer", sort: r => r.partyName ?? "", filter: { kind: "multi", value: r => r.partyName ?? "Any customer" } },
    { key: "reference", label: "Reference", sort: r => r.reference ?? "", filter: { kind: "text", value: r => r.reference ?? "" } },
    { key: "lines", label: "Ingredients", align: "right", sort: r => r.lineCount },
    { key: "trial", label: "Latest trial", sort: r => r.latestTrial ?? "", filter: { kind: "multi", value: r => r.latestTrial ?? "None" } },
    { key: "loads", label: "On batches", align: "right", sort: r => r.loadCount },
    { key: "status", label: "Status", sort: r => r.status, filter: { kind: "multi", value: r => r.status } },
  ], []);
  const lv = useListView(list, COLS, { storageKey: "formulas", defaultSort: "code" });

  return (
    <ListPage>
      <ListPageHeader title="Formulas" subtitle="The ingredient lists a batch is treated with, as a % of its weight or an amount per litre of medium. A customer approves a trial sample first; only an approved formula can go on a machine batch.">
        <button onClick={load} className="p-2 rounded-lg hover:bg-stone-800 text-stone-500" title="Refresh"><RefreshCw size={15} className={rows === null ? "animate-spin" : ""} /></button>
        <Button icon={Plus} onClick={() => setOpen("new")}>New formula</Button>
      </ListPageHeader>

      {rows === null ? <p className="px-4 py-8 text-center text-[13px] text-stone-500">Loading…</p> : (
        <>
          <ListToolbar lv={lv} noun="formula" plural="formulas" />
          <ListChips lv={lv} />
          <ListScroll lv={lv} empty={list.length === 0 ? "No formulas yet. Add one: its ingredients, how each amount is given, and the customer it is for." : "No formulas match the current filters."}>
            <table className={listTable}>
              <ListHead lv={lv} />
              <tbody>
                {lv.rows.map(r => (
                  <tr key={r.id} onClick={() => setOpen(r.id)} className={`${listRow()} cursor-pointer`}>
                    <td className="px-2 py-2"><span className="font-mono text-[12px] text-stone-300">{r.code}</span> <span className="text-stone-100 font-medium">{r.name}</span></td>
                    <td className="px-2 py-2 text-right tabular-nums text-stone-400">v{r.version}</td>
                    <td className="px-2 py-2 text-stone-400">{r.partyName ?? <span className="text-stone-600">Any customer</span>}</td>
                    <td className="px-2 py-2 text-stone-400">{r.reference ?? "—"}</td>
                    <td className="px-2 py-2 text-right tabular-nums text-stone-300">{r.lineCount}</td>
                    <td className={`px-2 py-2 ${r.latestTrial ? TRIAL_TONE[r.latestTrial] : "text-stone-600"}`}>{r.latestTrial ?? "None"}</td>
                    <td className="px-2 py-2 text-right tabular-nums text-stone-400">{r.loadCount || "—"}</td>
                    <td className={`px-2 py-2 ${STATUS_TONE[r.status] ?? ""}`}>{r.status}{r.status === "Approved" && r.approvedAt ? <span className="text-stone-500"> · {formatDate(r.approvedAt.slice(0, 10))}</span> : null}</td>
                  </tr>
                ))}
              </tbody>
              {lv.rows.length > 0 && <ListFoot lv={lv} noun="formula" plural="formulas" />}
            </table>
          </ListScroll>
        </>
      )}

      {open && <FormulaDrawer id={open === "new" ? null : open} items={items} parties={parties} onClose={() => setOpen(null)}
        onChanged={(message, openId) => {
          load();
          if (message) setToast({ message, type: "success" });
          setOpen(openId ?? null);
        }} />}
      <Toast toast={toast} onClose={() => setToast(null)} />
    </ListPage>
  );
}
