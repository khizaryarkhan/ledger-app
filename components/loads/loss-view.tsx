"use client";

/**
 * Process loss by source lot, over every finished load the lot went through, against the tolerance that applies (the customer's
 * own, else the organisation default). A loss above it is flagged; it is never a block. Also the tolerance settings.
 */

import { useEffect, useMemo, useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui";
import { Drawer, Field, SelectField, controlInset, t } from "@/components/form-kit";
import {
  useListView, ListToolbar, ListChips, ListScroll, ListHead, ListFoot, listTable, listRow, listNumCell, type ListColumn,
} from "@/components/list-view";
import { fmt } from "@/lib/format";

type Row = {
  lotId: string; lotNo: string | null; sourceLotNo: string | null; itemName: string; uom: string | null; ownerName: string | null;
  loadedQty: number; lossQty: number; finalQty: number; lossPct: number | null; loads: number; tolerancePct: number | null; verdict: string; abnormalQty: number;
};
const VERDICT: Record<string, { label: string; tone: string }> = {
  abnormal: { label: "Above tolerance", tone: "text-amber-400" }, within: { label: "Within tolerance", tone: "text-emerald-400" },
  gain: { label: "Gain", tone: "text-sky-400" }, report: { label: "Reported only", tone: "text-stone-400" }, none: { label: "—", tone: "text-stone-600" },
};

export function LossView({ refreshKey }: { refreshKey: number }) {
  const [rows, setRows] = useState<Row[] | null>(null);
  useEffect(() => {
    setRows(null);
    fetch("/api/production/batches/loss").then(r => r.json()).then(d => setRows(Array.isArray(d) ? d : [])).catch(() => setRows([]));
  }, [refreshKey]);
  const list = rows ?? [];
  const COLS = useMemo<ListColumn<Row>[]>(() => [
    { key: "lot", label: "Lot", sort: r => r.lotNo, filter: { kind: "text", value: r => `${r.lotNo ?? ""} ${r.sourceLotNo ?? ""}` } },
    { key: "item", label: "Item", sort: r => r.itemName, filter: { kind: "multi", value: r => r.itemName } },
    { key: "owner", label: "Customer", sort: r => r.ownerName ?? "", filter: { kind: "multi", value: r => r.ownerName ?? "Our own stock" } },
    { key: "loaded", label: "Loaded", align: "right", sort: r => r.loadedQty, sum: r => r.loadedQty },
    { key: "lost", label: "Lost", align: "right", sort: r => r.lossQty, sum: r => r.lossQty },
    { key: "final", label: "Came out", align: "right", sort: r => r.finalQty, sum: r => r.finalQty },
    { key: "pct", label: "Loss %", align: "right", sort: r => r.lossPct ?? -1e9, descFirst: true },
    { key: "tol", label: "Tolerance", align: "right", sort: r => r.tolerancePct ?? -1 },
    { key: "verdict", label: "Against tolerance", sort: r => r.verdict, filter: { kind: "multi", value: r => VERDICT[r.verdict]?.label ?? r.verdict } },
  ], []);
  const lv = useListView(list, COLS, { storageKey: "process-loss", defaultSort: "pct" });
  if (rows === null) return <div className="flex items-center gap-2 text-[13px] text-stone-500 py-10 justify-center"><Loader2 size={15} className="animate-spin" /> Loading…</div>;
  return (
    <>
      <ListToolbar lv={lv} noun="lot" />
      <ListChips lv={lv} />
      <ListScroll lv={lv} empty={list.length === 0 ? "No finished batches yet. Loss appears here once a batch is finished with what went in and came out." : "No lots match the current filters."}>
        <table className={listTable}>
          <ListHead lv={lv} />
          <tbody>
            {lv.rows.map(r => {
              const v = VERDICT[r.verdict] ?? VERDICT.none;
              return (
                <tr key={r.lotId} className={listRow()}>
                  <td className="px-2 py-2"><span className="font-mono text-[12px] text-stone-200">{r.lotNo}</span>{r.sourceLotNo ? <span className="text-[12px] text-stone-500"> ({r.sourceLotNo})</span> : null}</td>
                  <td className="px-2 py-2 text-stone-300">{r.itemName}</td>
                  <td className="px-2 py-2 text-stone-400">{r.ownerName ?? "Our own stock"}</td>
                  <td className={`${listNumCell} text-stone-300`}>{fmt.qty(r.loadedQty)} {r.uom ?? ""}</td>
                  <td className={`${listNumCell} text-stone-300`}>{fmt.qty(r.lossQty)}</td>
                  <td className={`${listNumCell} text-stone-300`}>{fmt.qty(r.finalQty)}</td>
                  <td className={`${listNumCell} ${r.verdict === "abnormal" ? "text-amber-400" : "text-stone-200"}`}>{r.lossPct == null ? "—" : `${fmt.qty(r.lossPct)} %`}</td>
                  <td className={`${listNumCell} text-stone-400`}>{r.tolerancePct == null ? "—" : `${fmt.qty(r.tolerancePct)} %`}</td>
                  <td className={`px-2 py-2 ${v.tone}`}>{v.label}{r.verdict === "abnormal" ? ` · ${fmt.qty(r.abnormalQty)} over` : ""}</td>
                </tr>
              );
            })}
          </tbody>
          {lv.rows.length > 0 && <ListFoot lv={lv} noun="lot" />}
        </table>
      </ListScroll>
    </>
  );
}

type Tol = { id: string; partyId: string | null; partyName: string | null; pct: number };

/** The organisation default and each customer's acceptable loss, in % of the quantity put in. */
export function ToleranceDrawer({ onClose, onChanged }: { onClose: () => void; onChanged: () => void }) {
  const [rows, setRows] = useState<Tol[] | null>(null);
  const [parties, setParties] = useState<{ id: string; name: string }[]>([]);
  const [def, setDef] = useState("");
  const [newParty, setNewParty] = useState("");
  const [newPct, setNewPct] = useState("");
  const [err, setErr] = useState<string | null>(null);

  async function load() {
    const r = await fetch("/api/production/loss-tolerances");
    const d = await r.json().catch(() => []);
    const list: Tol[] = Array.isArray(d) ? d : [];
    setRows(list);
    setDef(String(list.find(x => !x.partyId)?.pct ?? ""));
  }
  useEffect(() => {
    load();
    fetch("/api/customers").then(r => r.json()).then(d => setParties(Array.isArray(d) ? d.map((p: any) => ({ id: p.id, name: p.name })).sort((a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name)) : [])).catch(() => {});
  }, []);

  async function put(partyId: string | null, pct: number | null) {
    setErr(null);
    const r = await fetch("/api/production/loss-tolerances", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ partyId, pct }) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) { setErr(d?.error || "Could not save."); return false; }
    await load(); onChanged();
    return true;
  }
  const customers = (rows ?? []).filter(r => r.partyId);
  return (
    <Drawer title="Loss tolerance" subtitle="How much process loss is acceptable, as a % of the quantity put in." onClose={onClose}
      footer={<div className="flex items-center justify-between gap-3 px-5 py-3"><span className="text-[12px] text-rose-400">{err}</span><Button variant="ghost" onClick={onClose}>Close</Button></div>}>
      <div className="space-y-5">
        <p className={t.hint}>A loss above the tolerance is flagged as abnormal and shown on the batch and in the loss report. It never stops a batch being finished. With no tolerance a loss is only reported.</p>
        <Field label="Default for every customer" hint="Used when a customer has no tolerance of their own.">
          <div className="flex gap-2">
            <input inputMode="decimal" className={controlInset} value={def} onChange={e => setDef(e.target.value)} placeholder="no default" />
            <Button onClick={() => put(null, def === "" ? null : Number(def))}>Save</Button>
          </div>
        </Field>
        <div>
          <p className="text-[13px] font-medium text-stone-200 mb-2">Per customer</p>
          <div className="space-y-2">
            {customers.length === 0 && <p className={t.secondary}>No customer-specific tolerance.</p>}
            {customers.map(c => (
              <div key={c.id} className="flex items-center gap-3 rounded-lg border border-stone-800 px-3 py-1.5 text-[13px]">
                <span className="text-stone-200">{c.partyName}</span>
                <span className="ml-auto tabular-nums text-stone-300">{fmt.qty(c.pct)} %</span>
                <button onClick={() => put(c.partyId, null)} className="text-[12px] text-stone-500 hover:text-rose-400">Remove</button>
              </div>
            ))}
            <div className="flex gap-2 items-end pt-1">
              <div className="flex-1"><Field label="Customer"><SelectField inset value={newParty} onChange={e => setNewParty(e.target.value)}><option value="">Choose…</option>{parties.filter(p => !customers.some(c => c.partyId === p.id)).map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</SelectField></Field></div>
              <div className="w-28"><Field label="Tolerance %"><input inputMode="decimal" className={controlInset} value={newPct} onChange={e => setNewPct(e.target.value)} /></Field></div>
              <Button disabled={!newParty || newPct === ""} onClick={async () => { if (await put(newParty, Number(newPct))) { setNewParty(""); setNewPct(""); } }}>Add</Button>
            </div>
          </div>
        </div>
      </div>
    </Drawer>
  );
}
