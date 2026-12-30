"use client";

/** The gate passes goods came in on. A row opens the lots that came with it. */

import { useRef } from "react";
import { Camera, Image as ImageIcon, Undo2, Boxes } from "lucide-react";
import { useJob } from "@/components/use-job";
import { listTable, listRow, listNumCell } from "@/components/list-view";
import { RowMenu, RowOpen, openRow } from "@/components/row-actions";
import { formatDateShort } from "@/lib/format";
import type { GatePassReceipt } from "@/components/customer-stock/goods-lot";

const head = "px-2 py-2 text-left text-[11px] font-medium text-stone-500 whitespace-nowrap";

export function ReceiptsTable({ receipts, lotsOn, onOpen, onPhoto, onVoid }: {
  receipts: GatePassReceipt[]; lotsOn: (receiptId: string) => number;
  onOpen: (r: GatePassReceipt) => void; onPhoto: (r: GatePassReceipt, file: File) => void; onVoid: (r: GatePassReceipt) => void;
}) {
  const { may } = useJob();
  const file = useRef<HTMLInputElement>(null);
  const target = useRef<GatePassReceipt | null>(null);
  return (
    <div className="flex-1 overflow-auto">
      <input ref={file} type="file" accept="image/*,application/pdf" className="hidden" aria-label="Gate pass photo"
        onChange={e => { const f = e.target.files?.[0]; e.target.value = ""; if (f && target.current) onPhoto(target.current, f); }} />
      <table className={listTable}>
        <thead className="sticky top-0 bg-stone-900 z-20"><tr className="border-b border-stone-800">
          <th className={`${head} pl-4`}>Receipt</th><th className={head}>Customer</th><th className={head}>Gate pass</th><th className={head}>Received</th>
          <th className={`${head} text-right`}>Lots still here</th><th className={head}>Photo</th><th className={head}>Status</th><th className={head} />
        </tr></thead>
        <tbody>
          {receipts.map(r => {
            const live = r.status !== "Void", n = lotsOn(r.id);
            const opens = live && n > 0;
            return (
              <tr key={r.id} className={`${listRow()} ${opens ? "cursor-pointer" : ""}`} onClick={e => { if (opens) openRow(e, () => onOpen(r)); }}>
                <td className="px-2 py-2 pl-4">{opens ? <RowOpen onOpen={() => onOpen(r)}>{r.receiptNo}</RowOpen> : <span className="font-mono text-[12px] text-stone-400">{r.receiptNo}</span>}</td>
                <td className="px-2 py-2 text-stone-200">{r.partyName}</td>
                <td className="px-2 py-2 text-stone-300">{r.clientRef ?? "—"}</td>
                <td className="px-2 py-2 text-stone-400 whitespace-nowrap">{formatDateShort(r.receivedDate)}</td>
                <td className={`${listNumCell} text-stone-300`}>{live ? n : "—"}</td>
                <td className="px-2 py-2 text-[12px]">{r.photoName ? <a href={`/api/customer-stock/${r.id}/photo`} target="_blank" rel="noopener noreferrer" className="text-sky-400 hover:underline">View photo</a> : <span className="text-stone-500">None</span>}</td>
                <td className={`px-2 py-2 ${live ? "text-stone-300" : "text-stone-500 line-through"}`}>{live ? "Received" : "Void"}</td>
                <td className="px-2 py-2 text-right">
                  <RowMenu label={r.receiptNo ?? "this receipt"} items={[
                    opens && { label: "Show its lots", icon: Boxes, onClick: () => onOpen(r) },
                    !!r.photoName && { label: "View gate pass photo", icon: ImageIcon, onClick: () => { window.open(`/api/customer-stock/${r.id}/photo`, "_blank", "noopener"); } },
                    live && may("receive") && !r.photoName && { label: "Add gate pass photo", icon: Camera, onClick: () => { target.current = r; file.current?.click(); } },
                    live && may("receive") && { label: "Void receipt", icon: Undo2, danger: true, onClick: () => onVoid(r) },
                  ]} />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {receipts.length === 0 && <p className="py-16 text-center text-[13px] text-stone-400">No receipts match the search.</p>}
    </div>
  );
}
