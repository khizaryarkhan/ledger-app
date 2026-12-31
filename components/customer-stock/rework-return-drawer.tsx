"use client";

/** One return in full: every line that came back, whose fault it was, whether it is charged, and its rework batches. */

import Link from "next/link";
import { Button } from "@/components/ui";
import { Drawer, Section, SelectField, t } from "@/components/form-kit";
import { fmt, formatDateShort } from "@/lib/format";
import { REWORK_FAULTS, REWORK_WORK } from "@/lib/dyeing/rework";

export type ReworkLine = {
  id: string; lotNo: string | null; sourceLotNo: string | null; itemName: string; shade: string | null; noOriginal: boolean;
  weight: number; rolls: number | null; reason: string; fault: string; work: string; charge: boolean; over: number; overReason: string | null;
  pending: number; batches: { no: string | null; status: string }[];
};
export type ReworkReturn = { id: string; receiptNo: string | null; receivedDate: string; gatePassNo: string | null; expectedDate: string | null; status: string; partyName: string; photoName: string | null; lines: ReworkLine[] };

export const workLabel = (v: string) => REWORK_WORK.find(w => w.value === v)?.label ?? v;
export const faultLabel = (v: string) => REWORK_FAULTS.find(f => f.value === v)?.label ?? v;

export function ReworkReturnDrawer({ ret, onFault, onPlan, onPhoto, onVoid, onClose }: {
  ret: ReworkReturn; onFault: (l: ReworkLine, fault: string, charge: boolean) => void; onPlan: (l: ReworkLine) => void;
  onPhoto: (file: File) => void; onVoid: () => void; onClose: () => void;
}) {
  const live = ret.status !== "Void";
  return (
    <Drawer title={ret.receiptNo ?? "Return"} subtitle={`${ret.partyName}${live ? "" : " · void"}`} size="xl" onClose={onClose}
      footer={<div className="flex items-center justify-between gap-3 px-5 py-3">
        {live ? <button type="button" onClick={onVoid} className="text-[12px] text-stone-400 hover:text-rose-400">Void return</button> : <span />}
        <Button variant="ghost" onClick={onClose}>Close</Button>
      </div>}>
      <div className="space-y-6">
        <dl className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-[13px]">
          <Fact label="Gate pass">{ret.gatePassNo ?? "—"}</Fact>
          <Fact label="Received on">{formatDateShort(ret.receivedDate)}</Fact>
          <Fact label="Expected Completion Date">{ret.expectedDate ? formatDateShort(ret.expectedDate) : "Not set"}</Fact>
          <Fact label="Gate pass photo">
            {ret.photoName ? <a href={`/api/customer-stock/${ret.id}/photo`} target="_blank" rel="noopener noreferrer" className="text-sky-400 hover:underline">View photo</a>
              : live ? <label className="text-sky-400 hover:underline cursor-pointer focus-within:underline">Add photo<input type="file" accept="image/*,application/pdf" className="sr-only" onChange={e => { const f = e.target.files?.[0]; e.target.value = ""; if (f) onPhoto(f); }} /></label> : "None"}
          </Fact>
        </dl>
        {ret.lines.map(l => (
          <Section key={l.id} title={`${l.itemName}${l.shade ? ` · ${l.shade}` : ""}`}>
            <dl className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-[13px]">
              <Fact label="Lot">{l.lotNo ?? "—"}{l.sourceLotNo ? <span className="text-stone-400"> ({l.sourceLotNo})</span> : null}{l.noOriginal ? <div className="text-[12px] text-stone-400">No original lot</div> : null}</Fact>
              <Fact label="Returned">{fmt.weight(l.weight)} kg{l.rolls ? ` · ${l.rolls} rolls` : ""}</Fact>
              <Fact label="Reason">{l.reason}</Fact>
              <Fact label="Work to do">{workLabel(l.work)}</Fact>
            </dl>
            {l.over > 0 && <p className="text-[12px] text-amber-400">{fmt.weight(l.over)} kg more than was delivered{l.overReason ? `: ${l.overReason}` : ""}</p>}
            <div className="flex flex-wrap items-center gap-3">
              <label className="flex items-center gap-2 text-[12px] text-stone-300">Who caused it
                <SelectField inset className="h-8 text-[12px] w-auto" value={l.fault} disabled={!live} onChange={e => onFault(l, e.target.value, e.target.value === "exporter" && l.charge)}>
                  {REWORK_FAULTS.map(f => <option key={f.value} value={f.value}>{f.label}</option>)}
                </SelectField>
              </label>
              {l.fault === "exporter" && <label className="flex items-center gap-1.5 text-[12px] text-stone-300"><input type="checkbox" checked={l.charge} disabled={!live} onChange={e => onFault(l, l.fault, e.target.checked)} /> Charge the customer for this rework</label>}
            </div>
            {l.batches.length > 0
              ? <p className="text-[13px] text-stone-300">Rework batches: {l.batches.map((b, i) => <span key={b.no ?? i}>{i ? ", " : ""}<span className="font-mono text-[12px]">{b.no}</span> {b.status.toLowerCase()}</span>)}. <Link href="/supply-chain/loads" className="text-sky-400 hover:underline">Open Machine Batches</Link></p>
              : <p className={t.secondary}>No rework batch yet.</p>}
            {l.pending > 0 && <Button size="sm" onClick={() => onPlan(l)}>Plan rework batch · {fmt.weight(l.pending)} kg</Button>}
          </Section>
        ))}
      </div>
    </Drawer>
  );
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return <div><dt className="text-[12px] text-stone-400">{label}</dt><dd className="text-stone-100">{children}</dd></div>;
}
