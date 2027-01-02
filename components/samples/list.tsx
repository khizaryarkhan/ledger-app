"use client";

/** Samples: pieces customers sent to be tested and matched, and what each one waits for. */

import { useEffect, useMemo, useState } from "react";
import { ExternalLink, Loader2, Plus, TestTube } from "lucide-react";
import { ShadeName } from "@/components/shade-name";
import { useJob } from "@/components/use-job";
import { Button, EmptyState, Toast } from "@/components/ui";
import {
  ListChips, ListFoot, ListHead, ListPage, ListPageHeader, ListScroll, ListToolbar, listRow, listTable, useListView, type ListColumn,
} from "@/components/list-view";
import { ListFilterBar, RowMenu, RowOpen, openRow } from "@/components/row-actions";
import { SampleDrawer, type Cutting } from "@/components/samples/sample-drawer";
import { SampleDetail } from "@/components/samples/detail-drawer";
import { formatDateShort, localToday } from "@/lib/format";
import { matches } from "@/lib/dyeing/batch-list";
import { dueState } from "@/lib/dyeing/job-card";
import { kindLabel } from "@/lib/dyeing/sample-request";
import { SAMPLE_STAGE, fabricReceived, standing, type SampleStage } from "@/lib/dyeing/samples";
import type { SampleRow } from "@/lib/dyeing/samples-server";

type Tab = SampleStage | "all";
const TABS: { key: Tab; label: string }[] = [...(Object.keys(SAMPLE_STAGE) as SampleStage[]).map(key => ({ key, label: SAMPLE_STAGE[key] })), { key: "all", label: "All samples" }];
const DUE: Record<string, string> = { none: "text-stone-500", late: "text-rose-400", soon: "text-amber-400", ok: "text-stone-300" };
const fabricOf = (s: SampleRow) => (s.hasFabric ? s.itemName ?? "Not known yet" : "Colour reference only");

export function Samples() {
  const { may } = useJob();
  const [rows, setRows] = useState<SampleRow[] | null>(null);
  const [chosen, setTab] = useState<Tab | null>(null);
  const [q, setQ] = useState("");
  const [creating, setCreating] = useState(false);
  const [cutting, setCutting] = useState<Cutting | null>(null);   // the new sample is cut from bulk fabric
  const [open, setOpen] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);   // opened to be tested, not only read
  const [err, setErr] = useState("");
  const [toast, setToast] = useState<{ message: string; type: string } | null>(null);

  async function load() {
    const res = await fetch("/api/customer-stock/samples").catch(() => null), d = await res?.json().catch(() => null);
    if (!res?.ok || !d?.samples) return setErr(d?.error || "Could not load the samples");
    setErr(""); setRows(d.samples);
  }
  useEffect(() => {
    load();
    const asked = new URLSearchParams(window.location.search);
    if (!asked.get("new") && !asked.get("open")) return;
    window.history.replaceState(null, "", window.location.pathname);
    if (asked.get("party")) setCutting({ partyId: asked.get("party")!, shadeId: asked.get("shade") ?? "", itemId: asked.get("fabric") ?? "" });
    if (asked.get("new") === "1") setCreating(true);
    if (asked.get("open")) show(asked.get("open")!, asked.get("test") === "1");
  }, []);
  function show(id: string, test = false) { setTesting(test); setOpen(id); }
  const said = (message: string) => { setToast({ message, type: "success" }); load(); };

  const today = localToday();
  const found = useMemo(() => (rows ?? []).filter(s => matches(q, [s.sampleNo, s.partyName, s.colour, s.itemName, s.statedFabric, s.customerRef, s.brand, s.orderRef, s.styleNo])), [rows, q]);
  const tab: Tab = chosen ?? (["test", "formula", "send", "answer", "report"] as const).find(k => rows?.some(s => s.stage === k)) ?? "all";
  const shown = useMemo(() => found.filter(s => tab === "all" || s.stage === tab), [found, tab]);
  const COLS = useMemo<ListColumn<SampleRow>[]>(() => [
    { key: "no", label: "Sample", sort: r => r.sampleNo, filter: { kind: "text", value: r => `${r.sampleNo} ${r.customerRef ?? ""}` } },
    { key: "customer", label: "Customer", sort: r => r.partyName, filter: { kind: "multi", value: r => r.partyName } },
    { key: "colour", label: "Colour wanted", sort: r => r.colour, filter: { kind: "text", value: r => r.colour } },
    { key: "fabric", label: "Fabric", sort: fabricOf, filter: { kind: "multi", value: fabricOf } },
    { key: "quantity", label: "Fabric received", sort: r => r.grams, descFirst: true },
    { key: "received", label: "Received on", sort: r => r.receivedDate, descFirst: true },
    { key: "due", label: "Needed by", sort: r => `${r.rush && r.status === "Open" ? 0 : 1}${r.neededBy ?? "9999"}` },
    { key: "stage", label: "Where it stands", sort: r => SAMPLE_STAGE[r.stage] },
  ], []);
  const view = useListView(shown, COLS, { storageKey: "samples", defaultSort: "due" });

  return (
    <ListPage>
      <ListPageHeader title="Samples" subtitle="Pieces customers send to be tested and matched before the bulk fabric. They are never counted as stock.">
        {may("sample_in") && <Button icon={Plus} onClick={() => setCreating(true)}>Receive a sample</Button>}
      </ListPageHeader>
      {!rows ? (err ? <p className="px-6 py-4 text-[13px] text-rose-400">{err}</p>
        : <div className="flex items-center gap-2 text-[13px] text-stone-500 py-10 justify-center"><Loader2 size={15} className="animate-spin" /> Loading…</div>
      ) : !rows.length ? (
        <div className="p-6"><EmptyState icon={TestTube} title="No samples yet" description="When a customer sends a small piece or a colour to match, record it here. The lab tests it and says what the fabric is."
          action={<Button onClick={() => setCreating(true)}>Receive a sample</Button>} /></div>
      ) : (
        <>
          {err && <p className="px-6 py-2 text-[13px] text-rose-400">{err}</p>}
          <ListFilterBar label="Samples to show" tabs={TABS.map(x => ({ ...x, count: found.filter(s => x.key === "all" || s.stage === x.key).length }))}
            value={tab} onChange={setTab} q={q} onSearch={setQ} placeholder="Search sample, customer, colour…" />
          <ListToolbar lv={view} noun="sample" filtered={!!q.trim()} />
          <ListChips lv={view} />
          <ListScroll lv={view} empty="No samples here. Try another tab, or clear the search and filters.">
            <table className={listTable}>
              <ListHead lv={view} trailing={1} />
              <tbody>
                {view.rows.map(s => (
                  <tr key={s.id} className={`${listRow()} cursor-pointer`} onClick={e => openRow(e, () => show(s.id))}>
                    <td className="px-2 py-2"><RowOpen onOpen={() => show(s.id)}>{s.sampleNo}</RowOpen>{s.customerRef && <div className="text-[11px] text-stone-500">{s.customerRef}</div>}{s.kind !== "dip" && <div className="text-[11px] text-stone-400">{kindLabel(s.kind)}</div>}</td>
                    <td className="px-2 py-2 text-stone-200">{s.partyName}{s.brand && <div className="text-[11px] text-stone-500">{s.brand}</div>}</td>
                    <td className="px-2 py-2 text-stone-300"><ShadeName name={s.colour} colour={s.colourFamily} depth={s.depth} />{s.colourRef && <div className="text-[11px] text-stone-500">{s.colourRef}</div>}</td>
                    <td className="px-2 py-2 text-stone-300">{fabricOf(s)}{!s.itemName && s.statedFabric && <div className="text-[11px] text-stone-500">&quot;{s.statedFabric}&quot;</div>}</td>
                    <td className="px-2 py-2 font-semibold text-stone-100 tabular-nums">{fabricReceived(s) ?? <span className={`font-normal ${s.hasFabric && s.status === "Open" ? "text-amber-400" : "text-stone-400"}`}>{s.hasFabric ? "Not noted" : "None"}</span>}</td>
                    <td className="px-2 py-2 text-stone-400 whitespace-nowrap">{formatDateShort(s.receivedDate)}</td>
                    <td className={`px-2 py-2 whitespace-nowrap ${s.status === "Open" ? DUE[dueState(s.neededBy, today)] : "text-stone-500"}`}>{s.neededBy ? formatDateShort(s.neededBy) : "—"}{s.rush && s.status === "Open" && <div className="text-[11px] font-semibold text-amber-400">Rush</div>}</td>
                    <td className="px-2 py-2 text-stone-300">{standing(s)}{s.status === "Open" && s.stage !== "test" && s.tests > 0 && s.testsLeft.length > 0 && <div className="text-[12px] text-amber-400">{s.testsLeft.length} {s.testsLeft.length === 1 ? "test" : "tests"} still to do</div>}{s.stage === "answer" && s.customerSaid && <div className="text-[12px] font-semibold text-sky-400">{s.customerSaid.text}</div>}{s.stage === "answer" && s.sentOn && <div className="text-[11px] text-stone-500">sent {formatDateShort(s.sentOn)}</div>}</td>
                    <td className="px-2 py-2">
                      <div className="flex justify-end items-center gap-1.5 whitespace-nowrap">
                        {s.stage === "test" && may("lab") && <Button size="sm" variant="secondary" onClick={() => show(s.id, true)}>{s.testsLeft.length && s.tests ? "Record the other tests" : s.tests ? "Choose the fabric" : "Test the fabric"}</Button>}
                        <RowMenu label={s.sampleNo} items={[{ label: "Open sample", icon: ExternalLink, onClick: () => show(s.id) }]} />
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
              {view.rows.length > 0 && <ListFoot lv={view} noun="sample" trailing={1} />}
            </table>
          </ListScroll>
        </>
      )}
      {creating && <SampleDrawer cutting={cutting} onClose={() => { setCreating(false); setCutting(null); }} onDone={m => { setCreating(false); setCutting(null); said(m); }} />}
      {open && <SampleDetail id={open} test={testing} onClose={() => setOpen(null)} onChanged={said} />}
      <Toast toast={toast} onClose={() => setToast(null)} />
    </ListPage>
  );
}
