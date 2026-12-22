"use client";

/**
 * Customer-owned stock — goods held for a customer: tracked by lot, never on the books.
 * Industry-neutral: toll processing, contract manufacturing, co-packing and consignment all use it.
 */

import { useEffect, useMemo, useState } from "react";
import { Loader2, PackagePlus, Split, Undo2, Boxes, Cog, Merge, Tag, ClipboardList, Scale } from "lucide-react";
import { useRowSelection, ListSelectionBar } from "@/components/list-chrome";
import { LoadsDrawer, type PlanLot } from "@/components/customer-stock/loads-drawer";
import { Button, EmptyState, Toast } from "@/components/ui";
import {
  useListView, ListPage, ListPageHeader, ListToolbar, ListChips, ListScroll, ListHead, ListFoot,
  listTable, listRow, listNumCell, listCheckCell, listCheckbox, type ListColumn,
} from "@/components/list-view";
import { askConfirm } from "@/lib/dialogs";
import { fmt, formatDateShort, localToday } from "@/lib/format";
import { ReceiveDrawer } from "@/components/customer-stock/receive-drawer";
import { RelotDrawer, type RelotSource } from "@/components/customer-stock/relot-drawer";
import { MergeDrawer, type MergeCandidate } from "@/components/customer-stock/merge-drawer";
import { JobCardDrawer, type JobCardLot } from "@/components/customer-stock/job-card-drawer";
import { dueState, type JobCard } from "@/lib/dyeing/job-card";
import { RollsDrawer, type RollsLot } from "@/components/customer-stock/rolls-drawer";
import { ShadesDrawer } from "@/components/customer-stock/shades-drawer";
import { ReceivingSettingsDrawer } from "@/components/customer-stock/receiving-settings-drawer";
import { DyeLotDrawer, type DyeLotTarget } from "@/components/customer-stock/dye-lot-drawer";
import { uploadGatePassPhoto } from "@/components/customer-stock/gate-pass-photo";

type Lot = {
  expiryDate?: string | null; unitCost?: number;
  id: string; lotNo: string | null; sourceLotNo: string | null; status: string; itemId: string; itemName: string; baseUom: string | null;
  ownerPartyId: string; ownerName: string; received: number; remaining: number; receivedDate: string | null;
  packageCount: number | null; grossQty: number | null; altQty: number | null; altUom: string | null; descriptor: string | null;
  card: JobCard | null;
  rolls: { total: number; free: number } | null;
  receiving: { shadeId: string | null; dyeLot: string | null } | null;
};
type Receipt = { id: string; receiptNo: string | null; receivedDate: string; clientRef: string | null; status: string; partyName: string; photoName: string | null };

export function CustomerStockRegister() {
  const [lots, setLots] = useState<Lot[]>([]);
  const [receipts, setReceipts] = useState<Receipt[]>([]);
  const [loading, setLoading] = useState(true);
  const [receiving, setReceiving] = useState(false);
  const [relotting, setRelotting] = useState<RelotSource | null>(null);
  const [planning, setPlanning] = useState<PlanLot[] | null>(null);   // lots being planned into machine loads
  const [merging, setMerging] = useState<MergeCandidate[] | null>(null);   // lots being merged into one
  const [carding, setCarding] = useState<JobCardLot | null>(null);   // lot whose job card is being edited
  const [rolling, setRolling] = useState<RollsLot | null>(null);   // lot whose roll list is open
  const [shadesOpen, setShadesOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [dyeing, setDyeing] = useState<DyeLotTarget | null>(null);
  const [toast, setToast] = useState<any>(null);
  const say = (message: string, type = "success") => setToast({ message, type });

  async function load() {
    setLoading(true);
    try {
      const res = await fetch("/api/customer-stock");
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "Could not load customer stock");
      setLots(data.lots ?? []); setReceipts(data.receipts ?? []);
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

  async function addPhoto(r: Receipt, file: File | undefined) {
    if (!file) return;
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
    { key: "rem", label: "On hand", align: "right", sort: r => r.remaining, descFirst: true, sum: r => r.remaining },
    { key: "pk", label: "Packages", align: "right", sort: r => r.packageCount ?? 0 },
    { key: "shade", label: "Shade", sort: r => r.card?.shade ?? "", filter: { kind: "text", value: r => [r.card?.shade, r.card?.wash].filter(Boolean).join(" ") } },
    { key: "dye", label: "Dye lot", sort: r => r.receiving?.dyeLot ?? "", filter: { kind: "text", value: r => r.receiving?.dyeLot ?? "" } },
    { key: "due", label: "Expected Completion Date", sort: r => r.card?.promisedDate ?? "9999" },
  ], []);
  const today = localToday();
  const lv = useListView(lots, COLS, { storageKey: "customer-stock", defaultSort: "owner" });
  const sel = useRowSelection(lv.rows);
  const picked = lv.rows.filter(r => sel.isSelected(r.id) && r.status === "Open");
  // A load never mixes owners or items, so the action is offered only for a selection of one customer and one item.
  const pickedOk = picked.length > 0 && new Set(picked.map(p => p.ownerPartyId)).size === 1 && new Set(picked.map(p => p.itemId)).size === 1;
  const mergeOk = pickedOk && picked.length >= 2;
  const toMerge = (rs: Lot[]): MergeCandidate[] => rs.map(r => ({
    id: r.id, lotNo: r.lotNo, itemId: r.itemId, itemName: r.itemName, baseUom: r.baseUom, remaining: r.remaining,
    unitCost: r.unitCost ?? 0, expiryDate: r.expiryDate ?? null, receivedDate: r.receivedDate, ownerName: r.ownerName, ownerKey: r.ownerPartyId,
  }));
  const toPlan = (rs: Lot[]): PlanLot[] => rs.map(r => ({ id: r.id, lotNo: r.lotNo, itemName: r.itemName, baseUom: r.baseUom, remaining: r.remaining, ownerName: r.ownerName }));

  return (
    <ListPage>
      <ListPageHeader title="Customer-owned stock" subtitle="Goods you hold for a customer. They are tracked by lot to the roll or bag, cost nothing and never appear on your books. Convert a lot into internal lots when you split or re-lot it.">
        <button type="button" onClick={() => setShadesOpen(true)} className="h-8 px-3 rounded-md text-[12px] ring-1 ring-stone-700 bg-stone-800 text-stone-300 hover:text-stone-100">Shades</button>
        <button type="button" onClick={() => setSettingsOpen(true)} className="h-8 px-3 rounded-md text-[12px] ring-1 ring-stone-700 bg-stone-800 text-stone-300 hover:text-stone-100">Receiving settings</button>
        <Button icon={PackagePlus} onClick={() => setReceiving(true)}>Receive goods</Button>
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
          <ListToolbar lv={lv} noun="lot" />
          <ListChips lv={lv} />
          {sel.count > 0 && (
            <ListSelectionBar onClear={sel.clear} summary={<>{sel.count} lot{sel.count === 1 ? "" : "s"} selected</>}>
              <Button icon={Cog} disabled={!pickedOk} onClick={() => setPlanning(toPlan(picked))}
                title={pickedOk ? undefined : "Choose open lots of one item for one customer"}>Plan machine batches</Button>
              <Button icon={Tag} onClick={() => window.open(`/print/lot-labels?lotIds=${picked.map(p => p.id).join(",")}`, "_blank", "noopener")}
                title="Print a barcode label for each selected lot">Print lot labels</Button>
              <Button icon={Merge} disabled={!mergeOk} onClick={() => setMerging(toMerge(picked))}
                title={mergeOk ? undefined : "Choose two or more open lots of one item for one customer"}>Merge into one lot</Button>
            </ListSelectionBar>
          )}
          <ListScroll lv={lv} empty="No lots match the current filters.">
            <table className={listTable}>
              <ListHead lv={lv} selection={sel.selection} trailing={1} />
              <tbody>
                {lv.rows.map(r => (
                  <tr key={r.id} className={listRow(sel.isSelected(r.id))}>
                    <td className={listCheckCell}>
                      <input type="checkbox" checked={sel.isSelected(r.id)} onChange={() => sel.toggleOne(r.id)} className={listCheckbox} aria-label={`Select lot ${r.lotNo ?? ""}`} />
                    </td>
                    <td className="px-2 py-2 text-stone-200">{r.ownerName}</td>
                    <td className="px-2 py-2 text-stone-300">
                      {r.itemName}{r.descriptor ? <span className="text-stone-500"> · {r.descriptor}</span> : null}
                    </td>
                    <td className="px-2 py-2 font-mono text-[12px] text-stone-300">{r.lotNo}</td>
                    <td className="px-2 py-2 font-mono text-[12px] text-stone-400">{r.sourceLotNo ?? "—"}</td>
                    <td className="px-2 py-2 text-stone-500">{r.receivedDate ?? "—"}</td>
                    <td className={`${listNumCell} text-stone-400`}>{fmt.qty(r.received)} {r.baseUom}</td>
                    <td className={`${listNumCell} text-stone-200`}>{fmt.qty(r.remaining)} {r.baseUom}</td>
                    <td className={`${listNumCell} text-stone-500`}>
                      {r.packageCount ?? "—"}
                      {r.rolls ? <div className="text-[11px] text-stone-400">{r.rolls.free} of {r.rolls.total} rolls free</div> : null}
                    </td>
                    <td className="px-2 py-2 text-stone-300">{r.card?.shade ?? "—"}{r.card?.wash ? <div className="text-[11px] text-stone-500">{r.card.wash}</div> : null}</td>
                    <td className="px-2 py-2">
                      <button title="Set the dye lot" className="text-[12px] font-mono text-stone-300 hover:text-white"
                        onClick={() => setDyeing({ id: r.id, lotNo: r.lotNo, itemName: r.itemName, ownerName: r.ownerName, ownerPartyId: r.ownerPartyId, shadeId: r.receiving?.shadeId ?? null, dyeLot: r.receiving?.dyeLot ?? null })}>
                        {r.receiving?.dyeLot ?? "—"}
                      </button>
                    </td>
                    <td className={`px-2 py-2 ${r.status !== "Open" ? "text-stone-500" : { none: "text-stone-500", late: "text-rose-400", soon: "text-amber-400", ok: "text-stone-300" }[dueState(r.card?.promisedDate, today)]}`}>
                      {r.card?.promisedDate ? formatDateShort(r.card.promisedDate) : "—"}
                    </td>
                    <td className="px-2 py-2">
                      <div className="flex justify-end">
                        <button title="Roll weights" onClick={() => setRolling({ id: r.id, lotNo: r.lotNo, itemName: r.itemName, ownerName: r.ownerName, baseUom: r.baseUom })}
                          className="p-1.5 rounded-lg text-stone-500 hover:text-stone-200 hover:bg-stone-800"><Scale size={14} /></button>
                        <button title="Job card" onClick={() => setCarding({ id: r.id, lotNo: r.lotNo, itemName: r.itemName, ownerName: r.ownerName, card: r.card })}
                          className="p-1.5 rounded-lg text-stone-500 hover:text-stone-200 hover:bg-stone-800"><ClipboardList size={14} /></button>
                        {r.status === "Open" && (
                          <button title="Plan machine batches" onClick={() => setPlanning(toPlan([r]))}
                            className="p-1.5 rounded-lg text-stone-500 hover:text-stone-200 hover:bg-stone-800"><Cog size={14} /></button>
                        )}
                        {r.status === "Open" && (
                          <button title="Convert into internal lots" onClick={() => setRelotting({ id: r.id, lotNo: r.lotNo, itemName: r.itemName, baseUom: r.baseUom, remaining: r.remaining, ownerName: r.ownerName })}
                            className="p-1.5 rounded-lg text-stone-500 hover:text-stone-200 hover:bg-stone-800"><Split size={14} /></button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
              {lv.rows.length > 0 && <ListFoot lv={lv} noun="lot" trailing={1} />}
            </table>
          </ListScroll>

          {receipts.length > 0 && (
            <div className="px-6 py-4 border-t border-stone-800">
              <h3 className="text-[13px] font-semibold text-stone-300 mb-2">Recent receipts</h3>
              <ul className="divide-y divide-stone-800 text-[13px]">
                {receipts.slice(0, 8).map(r => (
                  <li key={r.id} className="flex items-center gap-3 py-1.5">
                    <span className="font-mono text-[12px] text-stone-300 w-24">{r.receiptNo}</span>
                    <span className="text-stone-200 flex-1">{r.partyName}{r.clientRef ? <span className="text-stone-500"> · {r.clientRef}</span> : null}</span>
                    <span className="text-stone-500">{r.receivedDate}</span>
                    {r.photoName ? (
                      <a href={`/api/customer-stock/${r.id}/photo`} target="_blank" rel="noopener noreferrer" className="text-[12px] text-sky-400 hover:underline">Photo</a>
                    ) : r.status !== "Void" && (
                      <label className="text-[12px] text-stone-500 hover:text-stone-200 cursor-pointer">Add photo
                        <input type="file" accept="image/*,application/pdf" className="hidden" onChange={e => addPhoto(r, e.target.files?.[0])} />
                      </label>
                    )}
                    {r.status === "Void" ? <span className="text-stone-500 w-16 text-right">Void</span> : (
                      <button title="Void this receipt" onClick={() => voidReceipt(r)} className="p-1.5 rounded-lg text-stone-500 hover:text-rose-400 hover:bg-stone-800"><Undo2 size={14} /></button>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}

      {receiving && <ReceiveDrawer onClose={() => setReceiving(false)} onDone={m => { setReceiving(false); say(m); load(); }} />}
      {rolling && <RollsDrawer lot={rolling} onClose={() => setRolling(null)} onDone={m => { setRolling(null); say(m); load(); }} />}
      {carding && <JobCardDrawer lot={carding} onClose={() => setCarding(null)} onDone={m => { setCarding(null); say(m); load(); }} />}
      {planning && <LoadsDrawer lots={planning} onClose={() => setPlanning(null)} onDone={m => { setPlanning(null); sel.clear(); say(m); load(); }} />}
      {merging && <MergeDrawer lots={merging} onClose={() => setMerging(null)} onDone={m => { setMerging(null); sel.clear(); say(m); load(); }} />}
      {relotting && <RelotDrawer lot={relotting} onClose={() => setRelotting(null)} onDone={m => { setRelotting(null); say(m); load(); }} />}
      {shadesOpen && <ShadesDrawer onClose={() => setShadesOpen(false)} />}
      {settingsOpen && <ReceivingSettingsDrawer onClose={() => setSettingsOpen(false)} onDone={m => { setSettingsOpen(false); say(m); }} />}
      {dyeing && <DyeLotDrawer lot={dyeing} onClose={() => setDyeing(null)} onDone={m => { setDyeing(null); say(m); load(); }} />}
      {toast && <Toast message={toast.message} type={toast.type} onClose={() => setToast(null)} />}
    </ListPage>
  );
}
