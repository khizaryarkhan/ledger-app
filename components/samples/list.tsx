"use client";

/** Samples: pieces customers sent to be tested and matched. A colour board to see the work by, and a list to work through it. */

import { useEffect, useMemo, useState } from "react";
import { LayoutGrid, List, Loader2, Plus, TestTube } from "lucide-react";
import { useJob } from "@/components/use-job";
import { Button, EmptyState, Toast } from "@/components/ui";
import { ListPage, ListPageHeader } from "@/components/list-view";
import { ListSearch } from "@/components/list-chrome";
import { SampleDrawer, type Cutting } from "@/components/samples/sample-drawer";
import { SampleDetail } from "@/components/samples/detail-drawer";
import { SampleBoard } from "@/components/samples/board";
import { SampleTable } from "@/components/samples/table";
import { localToday } from "@/lib/format";
import { matches } from "@/lib/dyeing/batch-list";
import { TILES, onBoard, type Step, type Tile } from "@/lib/dyeing/sample-board";
import type { SampleRow } from "@/lib/dyeing/samples-server";

type Mode = "board" | "list";
const MODE = "samples:mode", MODES: { key: Mode; label: string; icon: any }[] = [{ key: "board", label: "Board", icon: LayoutGrid }, { key: "list", label: "List", icon: List }];
const FIGURE: Record<Tile, string> = { due: "text-rose-400", rush: "text-amber-400", lab: "text-stone-100", customer: "text-stone-100", said: "text-sky-400" };

export function Samples() {
  const { may } = useJob();
  const [rows, setRows] = useState<SampleRow[] | null>(null);
  const [mode, setMode] = useState<Mode>("board");
  const [tile, setTile] = useState<Tile | null>(null);
  const [q, setQ] = useState("");
  const [creating, setCreating] = useState(false);
  const [cutting, setCutting] = useState<Cutting | null>(null);   // the new sample is cut from bulk fabric
  const [open, setOpen] = useState<{ id: string; start: Step["start"] } | null>(null);
  const [err, setErr] = useState("");
  const [toast, setToast] = useState<{ message: string; type: string } | null>(null);

  async function load() {
    const res = await fetch("/api/customer-stock/samples").catch(() => null), d = await res?.json().catch(() => null);
    if (!res?.ok || !d?.samples) return setErr(d?.error || "Could not load the samples");
    setErr(""); setRows(d.samples);
  }
  const show = (id: string, start: Step["start"] = null) => setOpen({ id, start });
  useEffect(() => {
    load();
    try { if (localStorage.getItem(MODE) === "list") setMode("list"); } catch { /* private browsing */ }
    const asked = new URLSearchParams(window.location.search);
    if (!asked.get("new") && !asked.get("open")) return;
    window.history.replaceState(null, "", window.location.pathname);
    if (asked.get("party")) setCutting({ partyId: asked.get("party")!, shadeId: asked.get("shade") ?? "", itemId: asked.get("fabric") ?? "" });
    if (asked.get("new") === "1") setCreating(true);
    if (asked.get("open")) show(asked.get("open")!, asked.get("test") === "1" ? "test" : null);
  }, []);
  function choose(m: Mode) { setMode(m); try { localStorage.setItem(MODE, m); } catch { /* private browsing */ } }
  const said = (message: string) => { setToast({ message, type: "success" }); load(); };

  const today = localToday(), all = rows ?? [];
  const found = useMemo(() => {
    const is = TILES.find(t => t.key === tile)?.is;
    return (rows ?? []).filter(s => (!is || is(s, today)) && matches(q, [s.sampleNo, s.partyName, s.colour, s.colourRef, s.colourFamily, s.itemName, s.statedFabric, s.customerRef, s.brand, s.orderRef, s.styleNo]));
  }, [rows, q, tile, today]);
  const narrowed = !!tile || !!q.trim(), boardRows = found.filter(onBoard), over = all.filter(s => !onBoard(s)).length;

  return (
    <ListPage>
      <ListPageHeader title="Samples" subtitle="Pieces customers send to be tested and matched before the bulk fabric. They are never counted as stock.">
        {all.length > 0 && <>
          <ListSearch value={q} onChange={setQ} placeholder="Search sample, customer, colour…" />
          <div role="group" aria-label="How to show the samples" className="flex rounded-md border border-stone-700 p-0.5">
            {MODES.map(m => <button key={m.key} type="button" aria-pressed={mode === m.key} onClick={() => choose(m.key)} className={`flex h-7 items-center gap-1.5 rounded px-2.5 text-[12px] font-medium transition-colors ${mode === m.key ? "bg-stone-700 text-stone-100" : "text-stone-400 hover:text-stone-200"}`}><m.icon size={13} /> {m.label}</button>)}
          </div>
        </>}
        {may("sample_in") && <Button icon={Plus} onClick={() => setCreating(true)}>Receive a sample</Button>}
      </ListPageHeader>
      {!rows ? (err ? <p className="px-6 py-4 text-[13px] text-rose-400">{err}</p>
        : <div className="flex items-center gap-2 text-[13px] text-stone-400 py-10 justify-center"><Loader2 size={15} className="animate-spin" /> Loading…</div>
      ) : !rows.length ? (
        <div className="p-6"><EmptyState icon={TestTube} title="No samples yet" description="When a customer sends a small piece or a colour to match, record it here. The lab tests it and says what the fabric is."
          action={may("sample_in") ? <Button onClick={() => setCreating(true)}>Receive a sample</Button> : undefined} /></div>
      ) : (
        <>
          {err && <p className="px-6 py-2 text-[13px] text-rose-400">{err}</p>}
          <div role="group" aria-label="Show only" className="flex gap-2 overflow-x-auto border-b border-stone-800 bg-stone-950 px-4 py-3 shrink-0">
            {TILES.map(t => {
              const n = all.filter(s => t.is(s, today)).length, on = tile === t.key;
              return (
                <button key={t.key} type="button" aria-pressed={on} title={on ? "Show all again" : t.hint} onClick={() => setTile(on ? null : t.key)}
                  className={`min-w-[150px] flex-1 rounded-lg border px-4 py-2.5 text-left transition-colors ${on ? "border-stone-500 bg-stone-800" : "border-stone-800 bg-stone-900 hover:border-stone-600"}`}>
                  <span className={`block text-[20px] font-semibold leading-tight tabular-nums ${n ? FIGURE[t.key] : "text-stone-500"}`}>{n}</span>
                  <span className="text-[12px] text-stone-400">{t.label}</span>
                </button>
              );
            })}
          </div>
          {mode === "board" ? (
            <>
              <SampleBoard rows={boardRows} today={today} may={may} onOpen={show} />
              {(narrowed || over > 0) && (
                <p className="flex flex-wrap gap-x-4 border-t border-stone-800 px-4 py-2 text-[12px] text-stone-400 shrink-0">
                  {narrowed && <span>Showing {boardRows.length} of {all.length - over} open samples. <button type="button" className="text-sky-400 hover:underline" onClick={() => { setTile(null); setQ(""); }}>Show all</button></span>}
                  {over > 0 && <span>{over} closed or cancelled. <button type="button" className="text-sky-400 hover:underline" onClick={() => choose("list")}>See them in the list</button></span>}
                </p>
              )}
            </>
          ) : <SampleTable rows={found} filtered={narrowed} today={today} may={may} onOpen={show} onChanged={said} onError={message => setToast({ message, type: "error" })} />}
        </>
      )}
      {creating && <SampleDrawer cutting={cutting} onClose={() => { setCreating(false); setCutting(null); }} onDone={m => { setCreating(false); setCutting(null); said(m); }} />}
      {open && <SampleDetail id={open.id} start={open.start} onClose={() => setOpen(null)} onChanged={said} />}
      <Toast toast={toast} onClose={() => setToast(null)} />
    </ListPage>
  );
}
