"use client";

/** One received lot in full: what it is, where it has gone, and everything that can be done with it. */

import { useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { Button } from "@/components/ui";
import { Drawer, Section, t } from "@/components/form-kit";
import type { RowAction } from "@/components/row-actions";
import { fmt, formatDateShort } from "@/lib/format";
import type { GoodsLot } from "@/components/customer-stock/goods-lot";

type Batch = { id: string; batchNo: string | null; status: string; machine: string; plannedStart: string | null; loadUom: string | null; dyeLotId: string | null; dyeLotNo: string | null; sources: { lotId: string; qty: number }[] };

export function GoodsDrawer({ lot, primary, actions, onClose }: { lot: GoodsLot; primary: ReactNode; actions: RowAction[]; onClose: () => void }) {
  const [batches, setBatches] = useState<Batch[] | null>(null);
  const [err, setErr] = useState(false);
  useEffect(() => {
    let live = true;
    fetch(`/api/production/batches?lotId=${lot.id}`).then(r => (r.ok ? r.json() : Promise.reject())).then(d => { if (live) setBatches(d); }).catch(() => { if (live) setErr(true); });
    return () => { live = false; };
  }, [lot.id]);
  const unit = lot.baseUom ?? "";
  const dyeLots = lot.receiving?.dyeLots ?? [];

  return (
    <Drawer title={lot.lotNo ?? "Received lot"} subtitle={`${lot.ownerName} · ${lot.itemName}`} size="xl" onClose={onClose}
      footer={<div className="flex items-center justify-end gap-3 px-5 py-3"><Button variant="ghost" onClick={onClose}>Close</Button>{primary}</div>}>
      <div className="space-y-6">
        <Section title="Goods">
          <dl className="grid grid-cols-2 sm:grid-cols-3 gap-x-4 gap-y-3 text-[13px]">
            <Fact label="Received">{fmt.weight(lot.received)} {unit}</Fact>
            <Fact label="Still here">{fmt.weight(lot.remaining)} {unit}</Fact>
            <Fact label="Rolls or packages">{lot.packageCount ?? "—"}{lot.rolls ? <span className="text-stone-400"> · {lot.rolls.free} of {lot.rolls.total} weighed rolls free</span> : null}</Fact>
            <Fact label="Received on">{lot.receivedDate ? formatDateShort(lot.receivedDate) : "—"}</Fact>
            <Fact label="Customer's lot">{lot.sourceLotNo ?? "—"}</Fact>
            <Fact label="Expected Completion Date">{lot.card?.promisedDate ? formatDateShort(lot.card.promisedDate) : "Not set"}</Fact>
            <Fact label="Colour">{lot.card?.shade ?? "Not set"}</Fact>
            <Fact label="Wash">{lot.card?.wash ?? "—"}</Fact>
            <Fact label="Dye lot">
              {dyeLots.length ? dyeLots.map((d, i) => <span key={d.id}>{i ? ", " : ""}<Link href={`/supply-chain/dye-lots/${d.id}`} className="text-sky-400 hover:underline">{d.no}</Link></span>) : "Not in one yet"}
            </Fact>
          </dl>
          {lot.card?.note && <p className={t.secondary}>Note: {lot.card.note}</p>}
        </Section>

        <Section title="Where it has gone">
          {err ? <p className="text-[12px] text-rose-400">Could not load its batches.</p>
            : batches === null ? <p className={t.secondary}>Loading…</p>
            : batches.length === 0 ? <p className={t.secondary}>Not in a machine batch yet.</p> : (
              <ul className="divide-y divide-stone-800 rounded-lg border border-stone-800 text-[13px]">
                {batches.map(b => (
                  <li key={b.id} className="flex items-center gap-3 px-3 py-2">
                    <span className="font-mono text-[12px] text-stone-100">{b.batchNo}</span>
                    <span className="flex-1 text-stone-400">{b.machine}{b.plannedStart ? ` · ${formatDateShort(b.plannedStart)}` : ""}</span>
                    <span className="tabular-nums text-stone-200">{fmt.weight(b.sources.filter(s => s.lotId === lot.id).reduce((n, s) => n + s.qty, 0))} {b.loadUom ?? unit}</span>
                    <span className="w-20 text-right text-stone-300">{b.status}</span>
                  </li>
                ))}
              </ul>
            )}
        </Section>

        <Section title="What you can do">
          <div className="flex flex-wrap gap-2">
            {actions.map(a => a.href
              ? <a key={a.label} href={a.href} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 h-7 px-2.5 rounded-md text-[12px] font-semibold ring-1 ring-stone-700 bg-stone-800 text-stone-200 hover:text-white">{a.icon ? <a.icon size={13} /> : null}{a.label}</a>
              : <Button key={a.label} size="sm" variant="secondary" icon={a.icon} onClick={a.onClick}>{a.label}</Button>)}
          </div>
        </Section>
      </div>
    </Drawer>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return <div><dt className="text-[12px] text-stone-400">{label}</dt><dd className="text-stone-100">{children}</dd></div>;
}
