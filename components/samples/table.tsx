"use client";

/** The list of samples: sorted, filtered, put into groups, with ticked samples worked on together. Made like the Collections Board's list. */

import { Fragment, useEffect, useMemo, useState } from "react";
import { Bookmark, CalendarDays, ChevronDown, ChevronRight, Download, ExternalLink, Printer, Send, SlidersHorizontal, X, Zap } from "lucide-react";
import { Button } from "@/components/ui";
import { controlInset } from "@/components/form-kit";
import { ListChips, ListFoot, ListHead, ListScroll, listCheckbox, listRow, listTable, useListView, type Filters, type ListColumn } from "@/components/list-view";
import { exportRowsToExcel, useRowSelection } from "@/components/list-chrome";
import { RowMenu, RowOpen, StatusTabs, openRow } from "@/components/row-actions";
import { BarMenu, MenuHeading, MenuItem, MenuLine, barBtn } from "@/components/samples/bar-menu";
import { ColourChip, TestMarks } from "@/components/samples/colour-face";
import { askConfirm } from "@/lib/dialogs";
import { fmt, formatDateShort, localToday } from "@/lib/format";
import { kindLabel, testLabel } from "@/lib/dyeing/sample-request";
import { SAMPLE_STAGE, fabricReceived, standing, type SampleStage } from "@/lib/dyeing/samples";
import { GROUPS, daysBetween, dueWords, groupSamples, isDue, nextStep, onBoard, testProgress, type GroupBy, type Step } from "@/lib/dyeing/sample-board";
import type { SampleRow } from "@/lib/dyeing/samples-server";

type Tab = SampleStage | "open" | "all";
const TABS: { key: Tab; label: string }[] = [{ key: "open", label: "All open" }, ...(Object.keys(SAMPLE_STAGE) as SampleStage[]).map(key => ({ key, label: SAMPLE_STAGE[key] })), { key: "all", label: "Everything" }];
const inTab = (s: SampleRow, tab: Tab) => tab === "all" || (tab === "open" ? onBoard(s) : s.stage === tab);
const DUE = { late: "font-semibold text-rose-400", soon: "font-semibold text-amber-400", ok: "text-stone-300" };
const fabricOf = (s: SampleRow) => (s.hasFabric ? s.itemName ?? "Not known yet" : "Only a colour came");
const grams = (n: number) => `${fmt.qty(n)} g`;
const capital = (s: string | null) => (s ? s[0].toUpperCase() + s.slice(1) : null);

const COLS: ListColumn<SampleRow>[] = [
  { key: "no", label: "Sample", sort: r => r.sampleNo, filter: { kind: "text", value: r => `${r.sampleNo} ${r.customerRef ?? ""}` } },
  { key: "colour", label: "Colour wanted", sort: r => r.colour, filter: { kind: "text", value: r => `${r.colour} ${r.colourRef ?? ""}` } },
  { key: "basic", label: "Basic colour", sort: r => r.colourFamily, filter: { kind: "multi", value: r => capital(r.colourFamily) } },
  { key: "due", label: "Needed by", sort: r => `${isDue(r, localToday()) ? 0 : 1}${r.rush && r.status === "Open" ? 0 : 1}${r.neededBy ?? "9999"}`, filter: { kind: "multi", value: r => (r.rush ? "Rush" : "Not a rush") } },
  { key: "customer", label: "Customer", sort: r => r.partyName, filter: { kind: "multi", value: r => r.partyName } },
  { key: "brand", label: "Buyer or brand", sort: r => r.brand, filter: { kind: "multi", value: r => r.brand } },
  { key: "fabric", label: "Fabric", sort: fabricOf, filter: { kind: "multi", value: fabricOf } },
  { key: "quantity", label: "Received", align: "right", sort: r => r.grams, descFirst: true, filter: { kind: "range", value: r => r.grams }, sum: r => r.grams ?? 0, sumFormat: grams },
  { key: "tests", label: "Tests", sort: r => r.testsLeft.length, descFirst: true, filter: { kind: "multi", value: r => { const p = testProgress(r); return !p ? "None asked for" : p.done === p.of ? "All done" : p.done ? "Some done" : "None done"; } } },
  { key: "dips", label: "Lab dips", sort: r => r.dips, descFirst: true, filter: { kind: "multi", value: r => (r.round ? `Round ${r.round}` : "None yet") } },
  { key: "received", label: "Received on", sort: r => r.receivedDate, descFirst: true },
  { key: "stage", label: "Where it stands", sort: r => Object.keys(SAMPLE_STAGE).indexOf(r.stage), filter: { kind: "multi", value: r => SAMPLE_STAGE[r.stage] } },
];
/** Off until asked for, so that the list opens readable. */
const HIDDEN = ["basic", "brand", "received"];

type SavedView = { name: string; tab: Tab; group: GroupBy; hidden: string[]; filters: Filters; sortCol: string | null; sortDir: "asc" | "desc" };
const VIEWS = "samples:views", LAYOUT = "samples:layout";
/** What was kept in this browser, trusted only where it still makes sense. */
function kept<T>(key: string, ok: (v: any) => T | null): T | null { try { return ok(JSON.parse(localStorage.getItem(key) ?? "null")); } catch { return null; } }
const keep = (key: string, v: unknown) => { try { localStorage.setItem(key, JSON.stringify(v)); } catch { /* private browsing: it lasts until the page is closed */ } };
const isGroup = (g: unknown): g is GroupBy => GROUPS.some(x => x.key === g);
const columns = (h: unknown): string[] => (Array.isArray(h) ? h.filter(k => COLS.some(c => c.key === k && c.key !== "no")) : HIDDEN);
const readView = (v: any): SavedView | null => (v && typeof v.name === "string" && TABS.some(x => x.key === v.tab) && isGroup(v.group) ? { name: v.name, tab: v.tab, group: v.group, hidden: columns(v.hidden), filters: v.filters && typeof v.filters === "object" ? v.filters : {}, sortCol: COLS.some(c => c.key === v.sortCol) ? v.sortCol : null, sortDir: v.sortDir === "desc" ? "desc" : "asc" } : null);

export function SampleTable({ rows, filtered, today, may, onOpen, onChanged, onError }: {
  rows: SampleRow[]; /** A search or a figure on top already narrows them. */ filtered: boolean; today: string; may: (duty: Step["duty"]) => boolean;
  onOpen: (id: string, start?: Step["start"]) => void; onChanged: (message: string) => void; onError: (message: string) => void;
}) {
  const [tab, setTab] = useState<Tab>("open");
  const [group, setGroup] = useState<GroupBy>("none");
  const [hidden, setHidden] = useState<string[]>(HIDDEN);
  const [shut, setShut] = useState<Set<string>>(new Set());
  const [views, setViews] = useState<SavedView[]>([]);
  const [name, setName] = useState("");
  const [day, setDay] = useState<string | null>(null);   // the date being given to the ticked samples
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const l = kept(LAYOUT, v => (v && isGroup(v.group) ? { group: v.group as GroupBy, hidden: columns(v.hidden) } : null));
    if (l) { setGroup(l.group); setHidden(l.hidden); }
    setViews(kept(VIEWS, v => (Array.isArray(v) ? v.map(readView).filter((x): x is SavedView => !!x) : null)) ?? []);
  }, []);
  function arrange(next: { group?: GroupBy; hidden?: string[] }) {
    const l = { group: next.group ?? group, hidden: next.hidden ?? hidden };
    setGroup(l.group); setHidden(l.hidden); setShut(new Set()); keep(LAYOUT, l);
  }

  const shown = useMemo(() => rows.filter(s => inTab(s, tab)), [rows, tab]);
  const cols = useMemo(() => COLS.map(c => ({ ...c, hidden: hidden.includes(c.key) })), [hidden]);
  const lv = useListView(shown, cols, { storageKey: "samples", defaultSort: "due" });
  const groups = useMemo(() => groupSamples(lv.rows, group, today), [lv.rows, group, today]);
  const sel = useRowSelection(lv.rows), picked = lv.rows.filter(r => sel.isSelected(r.id));
  const weight = (r: SampleRow[]) => grams(r.reduce((n, s) => n + (s.grams ?? 0), 0));

  const applyView = (v: SavedView) => { setTab(v.tab); arrange({ group: v.group, hidden: v.hidden }); lv.restore(v); };
  const saveViews = (v: SavedView[]) => { setViews(v); keep(VIEWS, v); };
  function addView() {
    const n = name.trim().slice(0, 60);
    if (!n) return;
    saveViews([...views.filter(v => v.name.toLowerCase() !== n.toLowerCase()), { name: n, tab, group, hidden, filters: lv.filters, sortCol: lv.sortCol, sortDir: lv.sortDir }]); setName("");
  }

  const exportThese = () => exportRowsToExcel({
    rows: picked.length ? picked : lv.rows, sheet: "Samples", filename: `samples-${localToday()}.xlsx`,
    columns: [
      { header: "Sample", value: r => r.sampleNo }, { header: "Customer", value: r => r.partyName, width: 24 }, { header: "Buyer or brand", value: r => r.brand }, { header: "Request", value: r => kindLabel(r.kind) }, { header: "Colour wanted", value: r => r.colour, width: 24 },
      { header: "Colour number", value: r => r.colourRef, width: 22 }, { header: "Basic colour", value: r => r.colourFamily }, { header: "Depth", value: r => r.depth }, { header: "Fabric", value: fabricOf, width: 36 }, { header: "Received (g)", value: r => r.grams },
      { header: "Received on", value: r => r.receivedDate }, { header: "Needed by", value: r => r.neededBy }, { header: "Rush", value: r => (r.rush ? "Yes" : "") }, { header: "Where it stands", value: r => standing(r), width: 26 },
      { header: "Tests still to do", value: r => r.testsLeft.join(", "), width: 36 }, { header: "Lab dip round", value: r => r.round || null }, { header: "Lab dip sent on", value: r => r.sentOn }, { header: "Customer's sample no.", value: r => r.customerRef }, { header: "Order", value: r => r.orderRef }, { header: "Style", value: r => r.styleNo },
    ],
  }).catch(() => onError("Could not make the Excel file."));

  async function plan(change: { rush?: boolean; neededBy?: string }, said: string) {
    setBusy(true);
    const res = await fetch("/api/customer-stock/samples", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ids: picked.map(s => s.id), ...change }) }).catch(() => null), d = await res?.json().catch(() => null);
    setBusy(false);
    if (!res?.ok) return onError(d?.error || "Could not change these samples.");
    setDay(null); sel.clear(); onChanged(`${d.changed} ${d.changed === 1 ? "sample" : "samples"} ${said}.`);
  }
  const toSend = picked.filter(s => s.stage === "send"), openOnly = picked.length > 0 && picked.every(s => s.status === "Open");
  async function markSent() {
    if (!await askConfirm(`Mark the lab dips of ${toSend.map(s => s.sampleNo).join(", ")} as sent today? No email goes to the customer from here.`)) return;
    setBusy(true);
    const not: string[] = [];
    for (const s of toSend) {
      const res = await fetch(`/api/customer-stock/samples/${s.id}/dips`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ sentDate: localToday() }) }).catch(() => null);
      if (!res?.ok) not.push(s.sampleNo);
    }
    setBusy(false); sel.clear();
    if (toSend.length > not.length) onChanged(`${toSend.length - not.length} marked as sent.${not.length ? ` Not marked: ${not.join(", ")}.` : ""}`); else onError("None of them could be marked as sent.");
  }

  const cell: Record<string, (s: SampleRow) => React.ReactNode> = {
    no: s => <><RowOpen onOpen={() => onOpen(s.id)}>{s.sampleNo}</RowOpen>{s.customerRef && <div className="text-[11px] text-stone-400">{s.customerRef}</div>}</>,
    colour: s => <span className="flex items-center gap-2.5"><ColourChip s={s} /><span className="min-w-0"><span className="block font-medium text-stone-100">{s.colour}</span><span className="block text-[11px] text-stone-400">{s.colourRef ?? (s.kind === "repeat" ? kindLabel(s.kind) : "")}</span></span></span>,
    basic: s => capital([s.depth, s.colourFamily].filter(Boolean).join(" ")) ?? "—",
    customer: s => <>{s.partyName}{hidden.includes("brand") && s.brand && <div className="text-[11px] text-stone-400">{s.brand}</div>}</>,
    brand: s => s.brand ?? "—",
    fabric: s => <div className="min-w-[10rem]">{fabricOf(s)}{!s.itemName && s.statedFabric && <div className="text-[11px] text-stone-400">&quot;{s.statedFabric}&quot;</div>}</div>,
    quantity: s => <span className="font-semibold text-stone-100 tabular-nums">{fabricReceived(s) ?? <span className={`font-normal ${s.hasFabric && s.status === "Open" ? "text-amber-400" : "text-stone-400"}`}>{s.hasFabric ? "Not noted" : "None"}</span>}</span>,
    tests: s => { const p = testProgress(s); return !p ? <span className="text-stone-400">{s.tests ? "Tested" : s.hasFabric ? "Not tested" : "—"}</span> : <div className="w-20 space-y-1" title={s.testsLeft.length ? `Still to do: ${s.testsLeft.join(", ")}` : `Done: ${s.askedTests!.map(testLabel).join(", ")}`}><TestMarks {...p} /><span className="text-[11px] text-stone-400">{p.done} of {p.of} done</span></div>; },
    dips: s => !s.round ? <span className="text-stone-400">—</span> : (
      <span className="flex items-center gap-1" title={`Round ${s.round}`}>
        {s.options.map(o => <span key={o.option} className={`flex h-6 min-w-6 items-center justify-center rounded border px-1 text-[11px] font-medium ${o.decision === "Approved" ? "border-emerald-500 text-emerald-400" : "border-stone-700 text-stone-300"}`}>{o.hex && <span aria-hidden className="mr-1 h-3 w-3 rounded-full border border-stone-600" style={{ backgroundColor: o.hex }} />}{o.option}</span>)}
        <span className="ml-1 whitespace-nowrap text-[11px] text-stone-400">round {s.round}</span>
      </span>),
    due: s => { const d = dueWords(s, today); return <span className="whitespace-nowrap">{s.neededBy ? <span className={d ? DUE[d.tone] : "text-stone-400"}>{formatDateShort(s.neededBy)}</span> : "—"}{d && d.tone !== "ok" && <span className={`block text-[11px] ${DUE[d.tone]}`}>{d.text}</span>}{s.rush && s.status === "Open" && <span className="block text-[11px] font-semibold text-amber-400">Rush</span>}</span>; },
    received: s => <span className="whitespace-nowrap text-stone-400">{formatDateShort(s.receivedDate)}</span>,
    stage: s => { const sent = s.stage === "answer" && s.sentOn ? daysBetween(s.sentOn, today) : null; return <>{standing(s)}{s.customerSaid && <div className="text-[12px] font-semibold text-sky-400">{s.customerSaid.text}</div>}{sent !== null && <div className={`text-[11px] ${sent >= 7 ? "font-semibold text-amber-400" : "text-stone-400"}`}>{sent < 1 ? "Sent today" : `Sent ${sent} ${sent === 1 ? "day" : "days"} ago`}</div>}</>; },
  };
  const width = lv.columns.length + 2;

  return (
    <>
      <div className="border-b border-stone-800 bg-stone-950 px-4 py-2 shrink-0"><StatusTabs label="Samples to show" tabs={TABS.map(x => ({ ...x, count: rows.filter(s => inTab(s, x.key)).length })).filter(x => x.count || x.key === tab || x.key === "open")} value={tab} onChange={setTab} /></div>
      <div className={`relative z-30 flex flex-wrap items-center gap-2 border-b px-4 py-2 shrink-0 ${picked.length ? "bg-primary/10 border-primary/30" : "bg-stone-900 border-stone-800"}`}>
        {picked.length ? (
          <>
            <button type="button" onClick={() => { sel.clear(); setDay(null); }} aria-label="Clear the ticks" className="rounded-md p-1 text-stone-400 hover:bg-stone-800 hover:text-stone-100"><X size={15} /></button>
            <span className="text-[13px] font-medium tabular-nums text-stone-100">{picked.length} ticked · {weight(picked)}</span>
            <div className="flex-1" />
            <a href={`/print/sample-tags?ids=${picked.map(s => s.id).join(",")}`} target="_blank" rel="noopener noreferrer" className={barBtn}><Printer size={13} /> Print tags</a>
            {openOnly && may("sample_in") && <>
              <button type="button" disabled={busy} className={barBtn} onClick={() => { const on = !picked.every(s => s.rush); plan({ rush: on }, on ? "marked as a rush" : "no longer a rush"); }}><Zap size={13} /> {picked.every(s => s.rush) ? "Remove the rush" : "Mark as rush"}</button>
              {day === null ? <button type="button" className={barBtn} onClick={() => setDay("")}><CalendarDays size={13} /> Change the date</button> : (
                <span className="flex items-center gap-1.5"><input autoFocus type="date" aria-label="Needed by" value={day} onChange={e => setDay(e.target.value)} className={`${controlInset} h-8 !w-36 text-[12px]`} />
                  <Button size="sm" disabled={busy || !day} onClick={() => plan({ neededBy: day }, `now needed by ${formatDateShort(day)}`)}>Set</Button></span>
              )}
            </>}
            <button type="button" className={barBtn} onClick={exportThese}><Download size={13} /> Export Excel</button>
            {toSend.length > 0 && may("lab") && <Button size="sm" icon={Send} disabled={busy} onClick={markSent}>Mark {toSend.length} as sent, no email</Button>}
          </>
        ) : (
          <>
            <span className="text-[12px] tabular-nums text-stone-400"><span className="font-semibold text-stone-200">{lv.rows.length}</span> {lv.rows.length === 1 ? "sample" : "samples"} · <span className="font-semibold text-stone-200">{weight(lv.rows)}</span> of fabric{lv.anyFilter || filtered ? " (filtered)" : ""}</span>
            <div className="flex-1" />
            <BarMenu label="Views" icon={Bookmark}>{close => <>
              <MenuHeading>Your saved views</MenuHeading>
              {!views.length && <p className="px-2.5 pb-2 text-[12px] text-stone-400">None yet. Arrange and filter the list, then save it here under a name.</p>}
              {views.map(v => <div key={v.name} className="flex items-center"><div className="min-w-0 flex-1"><MenuItem onClick={() => { applyView(v); close(); }}>{v.name}</MenuItem></div><button type="button" aria-label={`Delete the view ${v.name}`} onClick={() => saveViews(views.filter(x => x !== v))} className="rounded-md p-1.5 text-stone-400 hover:text-rose-400"><X size={12} /></button></div>)}
              <MenuLine />
              <form className="flex items-center gap-1.5 p-1.5" onSubmit={e => { e.preventDefault(); addView(); }}><input aria-label="Name of the view" placeholder="Morning lab list" value={name} onChange={e => setName(e.target.value)} className={`${controlInset} h-8 min-w-0 flex-1 text-[12px]`} /><Button size="sm" type="submit" disabled={!name.trim()}>Save</Button></form>
            </>}</BarMenu>
            <BarMenu label="Arrange" icon={SlidersHorizontal} mark={group !== "none"}>{() => <>
              <MenuHeading>Group by</MenuHeading>
              {GROUPS.map(g => <MenuItem key={g.key} on={group === g.key} onClick={() => arrange({ group: g.key })}>{g.label}</MenuItem>)}
              {group !== "none" && <><MenuLine /><MenuItem onClick={() => setShut(shut.size ? new Set() : new Set(groups.map(g => g.key)))}>{shut.size ? "Open all groups" : "Close all groups"}</MenuItem></>}
              <MenuLine /><MenuHeading>Columns</MenuHeading>
              {COLS.filter(c => c.key !== "no").map(c => <MenuItem key={c.key} on={!hidden.includes(c.key)} onClick={() => arrange({ hidden: hidden.includes(c.key) ? hidden.filter(k => k !== c.key) : [...hidden, c.key] })}>{c.label}</MenuItem>)}
            </>}</BarMenu>
            <button type="button" className={barBtn} disabled={!lv.rows.length} onClick={exportThese}><Download size={13} /> Export Excel</button>
          </>
        )}
      </div>
      <ListChips lv={lv} />
      <ListScroll lv={lv} empty="No samples here. Try another tab, or clear the search and filters.">
        <table className={listTable}>
          <ListHead lv={lv} selection={sel.selection} trailing={1} />
          <tbody>
            {groups.map(g => {
              const closed = shut.has(g.key), all = g.rows.every(r => sel.isSelected(r.id)), some = g.rows.some(r => sel.isSelected(r.id));
              return (
                <Fragment key={g.key}>
                  {group !== "none" && (
                    <tr className="border-b border-stone-800 bg-stone-900">
                      <td className="w-10 px-3 py-2"><input type="checkbox" aria-label={`Tick all of ${g.key}`} className={listCheckbox} checked={all} ref={el => { if (el) el.indeterminate = some && !all; }} onChange={() => g.rows.filter(r => sel.isSelected(r.id) === all).forEach(r => sel.toggleOne(r.id))} /></td>
                      <td colSpan={width - 1} className="px-2 py-2">
                        <button type="button" aria-expanded={!closed} onClick={() => setShut(p => { const n = new Set(p); if (!n.delete(g.key)) n.add(g.key); return n; })} className="flex w-full flex-wrap items-center gap-x-3 gap-y-0.5 text-left">
                          {closed ? <ChevronRight size={14} className="text-stone-400" /> : <ChevronDown size={14} className="text-stone-400" />}
                          <span className="text-[15px] font-semibold text-stone-100">{g.key}</span>
                          <span className="text-[12px] tabular-nums text-stone-400">{g.rows.length} {g.rows.length === 1 ? "sample" : "samples"} · {grams(g.grams)}</span>
                          {g.due > 0 && <span className="text-[12px] font-semibold text-rose-400">{g.due} due today or late</span>}
                          {g.rush > 0 && <span className="text-[12px] font-semibold text-amber-400">{g.rush} rush</span>}
                        </button>
                      </td>
                    </tr>
                  )}
                  {!closed && g.rows.map(s => {
                    const step = nextStep(s);
                    return (
                      <tr key={s.id} className={`${listRow(sel.isSelected(s.id))} cursor-pointer`} onClick={e => openRow(e, () => onOpen(s.id))}>
                        <td className="w-10 px-3 py-2"><input type="checkbox" aria-label={`Tick ${s.sampleNo}`} className={listCheckbox} checked={sel.isSelected(s.id)} onChange={() => sel.toggleOne(s.id)} /></td>
                        {lv.columns.map(c => <td key={c.key} className={`px-2 py-2 text-stone-300 ${c.align === "right" ? "text-right" : ""}`}>{cell[c.key](s)}</td>)}
                        <td className="sticky right-0 bg-stone-950 px-2 py-2"><div className="flex items-center justify-end gap-1.5 whitespace-nowrap">
                          {step && may(step.duty) && <Button size="sm" variant="secondary" onClick={() => onOpen(s.id, step.start)}>{step.label}</Button>}
                          <RowMenu label={s.sampleNo} items={[{ label: "Open sample", icon: ExternalLink, onClick: () => onOpen(s.id) }, { label: "Print tag", icon: Printer, href: `/print/sample-tag/${s.id}` }, s.tests > 0 && { label: "Print test results", icon: Printer, href: `/print/sample-results/${s.id}` }]} />
                        </div></td>
                      </tr>
                    );
                  })}
                </Fragment>
              );
            })}
          </tbody>
          {lv.rows.length > 0 && !hidden.includes("quantity") && <ListFoot lv={lv} noun="sample" selectable trailing={1} />}
        </table>
      </ListScroll>
    </>
  );
}
