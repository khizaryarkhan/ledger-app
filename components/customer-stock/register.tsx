"use client";

/**
 * Customer-owned stock — goods held for a customer: tracked by lot, never on the books.
 * Industry-neutral: toll processing, contract manufacturing, co-packing and consignment all use it.
 */

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Loader2, PackagePlus, Split, Boxes, Cog, Merge, Tag, ClipboardList, Scale, Palette, Printer, TestTube, X } from "lucide-react";
import { RowMenu, RowOpen, StatusTabs, openRow, type RowAction } from "@/components/row-actions";
import { matches } from "@/lib/dyeing/batch-list";
import { GoodsDrawer } from "@/components/customer-stock/goods-drawer";
import { ReceiptsTable } from "@/components/customer-stock/receipts-table";
import { receiptOf, type GoodsLot as Lot, type GatePassReceipt as Receipt } from "@/components/customer-stock/goods-lot";
import { LotDrawer, type ShadeOption } from "@/components/dye-lots/lot-drawer";
import type { ReceivedLine } from "@/lib/dyeing/dye-lot-server";
import { ListSearch, useRowSelection, ListSelectionBar } from "@/components/list-chrome";
import { LoadsDrawer, type PlanLot } from "@/components/customer-stock/loads-drawer";
import { useJob } from "@/components/use-job";
import { Button, EmptyState, Toast } from "@/components/ui";
import {
  useListView, ListPage, ListPageHeader, ListToolbar, ListChips, ListScroll, ListHead, ListFoot,
  listTable, listRow, listNumCell, listCheckCell, listCheckbox, type ListColumn,
} from "@/components/list-view";
import { askConfirm } from "@/lib/dialogs";
import { fmt, formatDateShort, localToday } from "@/lib/format";
import { ReceiveStart } from "@/components/samples/receive-start";
import { TestDrawer } from "@/components/samples/test-drawer";
import { RelotDrawer, type RelotSource } from "@/components/customer-stock/relot-drawer";
import { MergeDrawer, type MergeCandidate } from "@/components/customer-stock/merge-drawer";
import { JobCardDrawer, type JobCardLot } from "@/components/customer-stock/job-card-drawer";
import { dueState } from "@/lib/dyeing/job-card";
import { RollsDrawer, type RollsLot } from "@/components/customer-stock/rolls-drawer";
import { ShadesDrawer } from "@/components/customer-stock/shades-drawer";
import { ReceivingSettingsDrawer } from "@/components/customer-stock/receiving-settings-drawer";
import { uploadGatePassPhoto } from "@/components/customer-stock/gate-pass-photo";

type View = "waiting" | "lotted" | "all" | "receipts";

export function CustomerStockRegister() {
  const { may } = useJob();
  const [lots, setLots] = useState<Lot[]>([]);
  const [receipts, setReceipts] = useState<Receipt[]>([]);
  const [loading, setLoading] = useState(true);
  const [receiving, setReceiving] = useState(false);
  const [card, setCard] = useState<string | null>(null);   // approval card that opened the form
  const [relotting, setRelotting] = useState<RelotSource | null>(null);
  const [planning, setPlanning] = useState<PlanLot[] | null>(null);   // lots being planned into machine loads
  const [merging, setMerging] = useState<MergeCandidate[] | null>(null);   // lots being merged into one
  const [carding, setCarding] = useState<JobCardLot | null>(null);   // lot whose job card is being edited
  const [rolling, setRolling] = useState<RollsLot | null>(null);   // lot whose roll list is open
  const [testing, setTesting] = useState<string | null>(null);   // lot whose fabric is being tested
  const [opened, setOpened] = useState<string | null>(null);   // lot shown in full
  const [making, setMaking] = useState<ReceivedLine[] | null>(null);   // lines being made into a dye lot
  const [dye, setDye] = useState<{ waiting: ReceivedLine[]; shades: ShadeOption[] }>({ waiting: [], shades: [] });
  const [view, setView] = useState<View>("all");
  const [onReceipt, setOnReceipt] = useState<Receipt | null>(null);   // showing the lots of one receipt
  const [q, setQ] = useState("");
  const router = useRouter();
  const [shadesOpen, setShadesOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [toast, setToast] = useState<any>(null);
  // The Job Board's Receive goods button, a scanned approval card and the lab's "Test the fabric" land here with their form open.
  useEffect(() => {
    const asked = new URLSearchParams(window.location.search);
    if (!["new", "card", "test"].some(k => asked.get(k))) return;
    window.history.replaceState(null, "", window.location.pathname);
    if (asked.get("test")) return setTesting(asked.get("test"));
    setCard(asked.get("card")); setReceiving(true);
  }, []);
  const say = (message: string, type = "success") => setToast({ message, type });

  async function load() {
    // Only the first load blanks the page: refreshing after an action keeps the list and where you were in it.
    try {
      const [res, dyeRes] = await Promise.all([fetch("/api/customer-stock"), fetch("/api/customer-stock/dye-lots").catch(() => null)]);
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "Could not load customer stock");
      setLots(data.lots ?? []); setReceipts(data.receipts ?? []);
      const d = dyeRes?.ok ? await dyeRes.json().catch(() => null) : null;
      if (d) setDye({ waiting: d.waiting ?? [], shades: d.shades ?? [] });
      else say("Could not check which goods still need a dye lot. Refresh to try again.", "error");
    } catch (e: any) { say(e.message, "error"); } finally { setLoading(false); }
  }
  useEffect(() => { load(); }, []);

  async function voidReceipt(r: Receipt) {
    if (!await askConfirm(`Void receipt ${r.receiptNo ?? ""} from ${r.partyName}? This only works while none of the goods has been used or converted.`)) return;
    const res = await fetch(`/api/customer-stock/${r.id}`, { method: "DELETE" });
    const data = await res.json();
    if (!res.ok) { say(data?.error || "Could not void the receipt", "error"); return; }
    say("Receipt voided"); load();
  }

  async function addPhoto(r: Receipt, file: File) {
    try { await uploadGatePassPhoto(r.id, file); say("Photo saved"); load(); }
    catch (e: any) { say(e.message, "error"); }
  }

  const COLS = useMemo<ListColumn<Lot>[]>(() => [
    { key: "owner", label: "Customer", sort: r => r.ownerName, filter: { kind: "multi", value: r => r.ownerName } },
    { key: "item", label: "Item", sort: r => r.itemName, filter: { kind: "multi", value: r => r.itemName } },
    { key: "lot", label: "Our lot", sort: r => r.lotNo, filter: { kind: "text", value: r => r.lotNo ?? "" } },
    { key: "src", label: "Customer's lot", sort: r => r.sourceLotNo, filter: { kind: "text", value: r => r.sourceLotNo ?? "" } },
    { key: "rec", label: "Received", sort: r => r.receivedDate, descFirst: true },
    { key: "recv", label: "Received qty", align: "right", sort: r => r.received, descFirst: true },
    { key: "rem", label: "On hand", align: "right", sort: r => r.remaining, descFirst: true, sum: r => r.remaining, sumFormat: n => fmt.weight(n) },
    { key: "pk", label: "Packages", align: "right", sort: r => r.packageCount ?? 0 },
    { key: "shade", label: "Colour", sort: r => r.card?.shade ?? "", filter: { kind: "text", value: r => [r.card?.shade, r.card?.wash].filter(Boolean).join(" ") } },
    { key: "dye", label: "Dye lot", sort: r => r.receiving?.dyeLot ?? "", filter: { kind: "text", value: r => r.receiving?.dyeLot ?? "" } },
    { key: "due", label: "Expected Completion Date", sort: r => r.card?.promisedDate ?? "9999" },
  ], []);
  const today = localToday();
  const waitingBy = useMemo(() => new Map(dye.waiting.map(l => [l.lotId, l])), [dye.waiting]);
  const inDyeLot = (r: Lot) => (r.receiving?.dyeLots.length ?? 0) > 0;
  const receiptBy = useMemo(() => new Map(receipts.map(r => [r.id, r])), [receipts]);
  const found = useMemo(() => lots.filter(r => (!onReceipt || receiptOf(r) === onReceipt.id)
    && matches(q, [r.ownerName, r.itemName, r.descriptor, r.lotNo, r.sourceLotNo, r.card?.shade, r.card?.wash, r.receiving?.dyeLot,
      receiptBy.get(receiptOf(r) ?? "")?.receiptNo, receiptBy.get(receiptOf(r) ?? "")?.clientRef])), [lots, q, onReceipt, receiptBy]);
  const shown = useMemo(() => found.filter(r => (view === "waiting" ? waitingBy.has(r.id) : view === "lotted" ? inDyeLot(r) : true)), [found, view, waitingBy]);
  const receiptsFound = useMemo(() => receipts.filter(r => matches(q, [r.receiptNo, r.partyName, r.clientRef])), [receipts, q]);
  const tabs: { key: View; label: string; count: number }[] = [
    { key: "all", label: "All goods", count: found.length },
    { key: "waiting", label: "Needs a dye lot", count: found.filter(r => waitingBy.has(r.id)).length },
    { key: "lotted", label: "In a dye lot", count: found.filter(inDyeLot).length },
    { key: "receipts", label: "Receipts", count: receiptsFound.length },
  ];
  const showReceipt = (r: Receipt) => { setQ(""); lv.clearAll(); setOnReceipt(r); setView("all"); };
  const lv = useListView(shown, COLS, { storageKey: "customer-stock", defaultSort: "owner" });
  const sel = useRowSelection(lv.rows);
  const picked = lv.rows.filter(r => sel.isSelected(r.id) && r.status === "Open");
  // A load never mixes owners or items, so the action is offered only for a selection of one customer and one item.
  const pickedOk = picked.length > 0 && new Set(picked.map(p => p.ownerPartyId)).size === 1 && new Set(picked.map(p => p.itemId)).size === 1;
  const mergeOk = pickedOk && picked.length >= 2;
  const toMerge = (rs: Lot[]): MergeCandidate[] => rs.map(r => ({
    id: r.id, lotNo: r.lotNo, itemId: r.itemId, itemName: r.itemName, baseUom: r.baseUom, remaining: r.remaining,
    unitCost: r.unitCost ?? 0, expiryDate: r.expiryDate ?? null, receivedDate: r.receivedDate, ownerName: r.ownerName, ownerKey: r.ownerPartyId,
  }));
  const pickedLines = picked.map(p => waitingBy.get(p.id)).filter(Boolean) as ReceivedLine[];
  const lotOk = picked.length > 0 && pickedLines.length === picked.length && new Set(pickedLines.map(l => l.partyId)).size === 1
    && new Set(pickedLines.map(l => l.shadeId).filter(Boolean)).size <= 1;
  const pickedFree = !picked.some(inDyeLot);   // goods in a dye lot are planned, merged and converted from there
  const toPlan = (rs: Lot[]): PlanLot[] => rs.map(r => ({ id: r.id, lotNo: r.lotNo, itemName: r.itemName, baseUom: r.baseUom, remaining: r.remaining, ownerName: r.ownerName }));

  /** The next step of a lot: into a dye lot, or on to the one it is in. */
  function primaryOf(r: Lot, size?: "sm") {
    const line = waitingBy.get(r.id);
    if (line) return !may("plan") ? null : <Button size={size} variant={size ? "secondary" : "primary"} onClick={() => { setOpened(null); setMaking([line]); }}>Make dye lot</Button>;
    const first = r.receiving?.dyeLots[0];
    return first ? <Button size={size} variant={size ? "secondary" : "primary"} onClick={() => router.push(`/supply-chain/dye-lots/${first.id}`)}>Open dye lot</Button> : null;
  }
  function actionsOf(r: Lot): RowAction[] {
    const on = (fn: () => void) => () => { setOpened(null); fn(); };
    const free = r.status === "Open" && !inDyeLot(r);
    return [
      may("job_card") && { label: "Edit job card", icon: ClipboardList, onClick: on(() => setCarding({ id: r.id, lotNo: r.lotNo, itemName: r.itemName, ownerName: r.ownerName, card: r.card, shadeOnRecord: r.receiving?.shade })) },
      r.sourceType === "customer" && may("lab") && { label: "Test the fabric", icon: TestTube, onClick: on(() => setTesting(r.id)) },
      may("receive") && { label: "Roll weights", icon: Scale, onClick: on(() => setRolling({ id: r.id, lotNo: r.lotNo, itemName: r.itemName, ownerName: r.ownerName, baseUom: r.baseUom })) },
      free && may("plan") && { label: "Plan without a dye lot", icon: Cog, onClick: on(() => setPlanning(toPlan([r]))) },
      free && may("job_card") && { label: "Convert into internal lots", icon: Split, onClick: on(() => setRelotting({ id: r.id, lotNo: r.lotNo, itemName: r.itemName, baseUom: r.baseUom, remaining: r.remaining, ownerName: r.ownerName })) },
      { label: "Print job card", icon: Printer, href: `/print/job-card/${r.id}` },
      { label: "Print lot label", icon: Tag, href: `/print/lot-labels?lotIds=${r.id}` },
    ].filter(Boolean) as RowAction[];
  }
  const openedLot = lots.find(l => l.id === opened);

  return (
    <ListPage>
      <ListPageHeader title="Receive goods" subtitle="Goods your customers sent you, by lot. They stay the customer's and never appear on your books.">
        {may("shade") && <button type="button" onClick={() => setShadesOpen(true)} className="h-8 px-3 rounded-md text-[12px] ring-1 ring-stone-700 bg-stone-800 text-stone-300 hover:text-stone-100">Colours</button>}
        {may("setup") && <button type="button" onClick={() => setSettingsOpen(true)} className="h-8 px-3 rounded-md text-[12px] ring-1 ring-stone-700 bg-stone-800 text-stone-300 hover:text-stone-100">Receiving settings</button>}
        {may("receive") && <Button icon={PackagePlus} onClick={() => setReceiving(true)}>Receive goods</Button>}
      </ListPageHeader>

      {loading ? (
        <div className="flex items-center gap-2 text-[13px] text-stone-500 py-10 justify-center"><Loader2 size={15} className="animate-spin" /> Loading…</div>
      ) : lots.length === 0 && receipts.length === 0 ? (
        <div className="p-6">
          <EmptyState icon={Boxes} title="No customer goods yet"
            description="When a customer sends you goods to process or store, record them here. Each lot gets your internal lot number and keeps the customer's own number beside it."
            action={<Button icon={PackagePlus} onClick={() => setReceiving(true)}>Receive goods</Button>} />
        </div>
      ) : (
        <>
          <div className="flex items-center justify-between gap-3 px-4 py-2 border-b border-stone-800 bg-stone-950 shrink-0 flex-wrap">
            <StatusTabs label="Goods to show" tabs={tabs} value={view} onChange={setView} />
            <ListSearch value={q} onChange={setQ} placeholder={view === "receipts" ? "Search receipt, customer…" : "Search lot, customer, colour…"} />
          </div>
          {view === "receipts" ? (
            <ReceiptsTable receipts={receiptsFound} lotsOn={id => lots.filter(l => receiptOf(l) === id).length} onOpen={showReceipt} onPhoto={addPhoto} onVoid={voidReceipt} />
          ) : (<>
          {onReceipt && (
            <div className="flex items-center gap-2 px-4 py-1.5 border-b border-stone-800 bg-stone-950 text-[12px] text-stone-300 shrink-0">
              Lots received on {onReceipt.receiptNo}{onReceipt.clientRef ? ` · ${onReceipt.clientRef}` : ""}
              <button type="button" onClick={() => setOnReceipt(null)} className="inline-flex items-center gap-1 text-stone-400 hover:text-stone-100"><X size={12} /> Show all goods</button>
            </div>
          )}
          <ListToolbar lv={lv} noun="lot" filtered={!!q.trim() || !!onReceipt} />
          <ListChips lv={lv} />
          {sel.count > 0 && (
            <ListSelectionBar onClear={sel.clear} summary={<>{sel.count} lot{sel.count === 1 ? "" : "s"} selected</>}>
              {may("plan") && <Button icon={Palette} disabled={!lotOk} onClick={() => setMaking(pickedLines)}
                title={lotOk ? undefined : "Choose goods of one customer and one colour that still need a dye lot"}>Make dye lot</Button>}
              {may("plan") && <Button variant="secondary" icon={Cog} disabled={!pickedOk || !pickedFree} onClick={() => setPlanning(toPlan(picked))}
                title={!pickedFree ? "Goods in a dye lot are planned from the dye lot" : pickedOk ? undefined : "Choose open lots of one item for one customer"}>Plan without a dye lot</Button>}
              <Button variant="secondary" icon={Tag} onClick={() => window.open(`/print/lot-labels?lotIds=${picked.map(p => p.id).join(",")}`, "_blank", "noopener")}
                title="Print a barcode label for each selected lot">Print lot labels</Button>
              {may("job_card") && <Button variant="secondary" icon={Merge} disabled={!mergeOk || !pickedFree} onClick={() => setMerging(toMerge(picked))}
                title={!pickedFree ? "Goods in a dye lot cannot be merged" : mergeOk ? undefined : "Choose two or more open lots of one item for one customer"}>Merge into one lot</Button>}
            </ListSelectionBar>
          )}
          <ListScroll lv={lv} empty="No goods here. Try another tab, or clear the search and filters.">
            <table className={listTable}>
              <ListHead lv={lv} selection={sel.selection} trailing={1} />
              <tbody>
                {lv.rows.map(r => (
                  <tr key={r.id} className={`${listRow(sel.isSelected(r.id))} cursor-pointer`} onClick={e => openRow(e, () => setOpened(r.id))}>
                    <td className={listCheckCell} onClick={e => e.stopPropagation()}>
                      <input type="checkbox" checked={sel.isSelected(r.id)} onChange={() => sel.toggleOne(r.id)} className={listCheckbox} aria-label={`Select lot ${r.lotNo ?? ""}`} />
                    </td>
                    <td className="px-2 py-2 text-stone-200">{r.ownerName}</td>
                    <td className="px-2 py-2 text-stone-300">
                      {r.itemName}{r.descriptor ? <span className="text-stone-500"> · {r.descriptor}</span> : null}
                    </td>
                    <td className="px-2 py-2"><RowOpen onOpen={() => setOpened(r.id)}>{r.lotNo ?? "Lot"}</RowOpen></td>
                    <td className="px-2 py-2 font-mono text-[12px] text-stone-400">{r.sourceLotNo ?? "—"}</td>
                    <td className="px-2 py-2 text-stone-500 whitespace-nowrap">{r.receivedDate ? formatDateShort(r.receivedDate) : "—"}</td>
                    <td className={`${listNumCell} text-stone-400`}>{fmt.weight(r.received)} {r.baseUom}</td>
                    <td className={`${listNumCell} text-stone-200`}>{fmt.weight(r.remaining)} {r.baseUom}</td>
                    <td className={`${listNumCell} text-stone-500`}>
                      {r.packageCount ?? "—"}
                      {r.rolls ? <div className="text-[11px] text-stone-400">{r.rolls.free} of {r.rolls.total} rolls free</div> : null}
                    </td>
                    <td className="px-2 py-2 text-stone-300">{r.card?.shade ?? "—"}{r.card?.wash ? <div className="text-[11px] text-stone-500">{r.card.wash}</div> : null}</td>
                    <td className="px-2 py-2">
                      {r.receiving?.dyeLots.length
                        ? r.receiving.dyeLots.map(d => <Link key={d.id} href={`/supply-chain/dye-lots/${d.id}`} className="block text-[12px] font-mono text-sky-400 hover:underline">{d.no}</Link>)
                        : <span className="text-stone-500">—</span>}
                    </td>
                    <td className={`px-2 py-2 ${r.status !== "Open" ? "text-stone-500" : { none: "text-stone-500", late: "text-rose-400", soon: "text-amber-400", ok: "text-stone-300" }[dueState(r.card?.promisedDate, today)]}`}>
                      {r.card?.promisedDate ? formatDateShort(r.card.promisedDate) : "—"}
                    </td>
                    <td className="px-2 py-2">
                      <div className="flex justify-end items-center gap-1.5 whitespace-nowrap">
                        {primaryOf(r, "sm")}
                        <RowMenu label={r.lotNo ?? "this lot"} items={actionsOf(r)} />
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
              {lv.rows.length > 0 && <ListFoot lv={lv} noun="lot" selectable trailing={1} />}
            </table>
          </ListScroll>
          </>)}
        </>
      )}

      {receiving && <ReceiveStart card={card} onClose={() => { setReceiving(false); setCard(null); }} onDone={m => { setReceiving(false); setCard(null); say(m); load(); }} />}
      {openedLot && <GoodsDrawer lot={openedLot} primary={primaryOf(openedLot)} actions={actionsOf(openedLot)} onClose={() => setOpened(null)} />}
      {making && <LotDrawer lines={making} free={dye.waiting} shades={dye.shades} onClose={() => setMaking(null)} onDone={id => router.push(`/supply-chain/dye-lots/${id}`)} />}
      {testing && <TestDrawer subject={{ kind: "lot", id: testing }} onClose={() => setTesting(null)} onDone={m => { setTesting(null); say(m); load(); }} />}
      {rolling && <RollsDrawer lot={rolling} onClose={() => setRolling(null)} onDone={m => { setRolling(null); say(m); load(); }} />}
      {carding && <JobCardDrawer lot={carding} onClose={() => setCarding(null)} onDone={m => { setCarding(null); say(m); load(); }} />}
      {planning && <LoadsDrawer lots={planning} onClose={() => setPlanning(null)} onDone={m => { setPlanning(null); sel.clear(); say(m); load(); }} />}
      {merging && <MergeDrawer lots={merging} onClose={() => setMerging(null)} onDone={m => { setMerging(null); sel.clear(); say(m); load(); }} />}
      {relotting && <RelotDrawer lot={relotting} onClose={() => setRelotting(null)} onDone={m => { setRelotting(null); say(m); load(); }} />}
      {shadesOpen && <ShadesDrawer onClose={() => setShadesOpen(false)} />}
      {settingsOpen && <ReceivingSettingsDrawer onClose={() => setSettingsOpen(false)} onDone={m => { setSettingsOpen(false); say(m); }} />}
      <Toast toast={toast} onClose={() => setToast(null)} />
    </ListPage>
  );
}
