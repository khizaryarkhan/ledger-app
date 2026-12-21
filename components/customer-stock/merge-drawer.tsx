"use client";

/**
 * Merge several lots of one item (and one owner) into ONE new lot. The mirror of the re-lot drawer.
 * Cost is the weighted average of what is taken and expiry the earliest of the sources; value does not
 * change and nothing posts to the books. The preview uses the same rules as the server (lib/dyeing/merge).
 */

import { useMemo, useState } from "react";
import { Drawer, DrawerFooter, Field, controlInset } from "@/components/form-kit";
import { fmt, localToday } from "@/lib/format";
import { mergeError, mergeResult, type MergeLot } from "@/lib/dyeing/merge";

export type MergeCandidate = {
  id: string; lotNo: string | null; itemId: string; itemName: string; baseUom: string | null;
  remaining: number; unitCost?: number; expiryDate?: string | null; receivedDate?: string | null; ownerName?: string | null; ownerKey?: string | null;
};

export function MergeDrawer({ lots, onClose, onDone }: { lots: MergeCandidate[]; onClose: () => void; onDone: (summary: string) => void }) {
  const [date, setDate] = useState(localToday());
  const [lotNo, setLotNo] = useState("");
  const [reason, setReason] = useState("");
  const [qtys, setQtys] = useState<string[]>(() => lots.map(l => String(l.remaining)));
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const uom = lots[0]?.baseUom ?? "";

  const asRules = useMemo<MergeLot[]>(() => lots.map((l, i) => ({
    lotId: l.id, itemId: l.itemId, remaining: l.remaining, unitCost: l.unitCost ?? 0, ownerPartyId: l.ownerKey ?? null,
    receivedDate: l.receivedDate ?? null, expiryDate: l.expiryDate ?? null, take: Number(qtys[i]) || 0,
  })), [lots, qtys]);
  const problem = mergeError(asRules, { date, lotNo });
  const preview = problem ? null : mergeResult(asRules);

  async function save() {
    if (problem) { setErr(problem); return; }
    setSaving(true); setErr(null);
    try {
      const res = await fetch("/api/inventory/merge-lots", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ date, lotNo, reason, sources: lots.map((l, i) => ({ lotId: l.id, qty: Number(qtys[i]) })) }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "Could not merge the lots");
      onDone(`${data.relotNo}: ${(data.mergedFrom ?? []).join(", ")} became lot ${data.lot?.lotNo ?? ""}.`);
    } catch (e: any) { setErr(e.message); } finally { setSaving(false); }
  }

  return (
    <Drawer
      title={`Merge ${lots.length} lots into one`}
      subtitle={`${lots[0]?.itemName}${lots[0]?.ownerName ? ` · ${lots[0].ownerName}` : ""}. Each original stays traceable from the new lot.`}
      onClose={onClose}
      footer={<DrawerFooter saving={saving} onClose={onClose} onSave={save} saveLabel="Merge" err={err} />}
    >
      <div className="space-y-5">
        <div className="grid grid-cols-2 gap-3">
          <Field label="Date" required><input type="date" className={controlInset} value={date} onChange={e => setDate(e.target.value)} /></Field>
          <Field label="New lot no." hint="Leave blank to assign automatically"><input className={controlInset} value={lotNo} onChange={e => setLotNo(e.target.value)} /></Field>
        </div>
        <Field label="Reason" hint="e.g. Combine to fill a full batch"><input className={controlInset} value={reason} onChange={e => setReason(e.target.value)} /></Field>

        <div className="space-y-2">
          {lots.map((l, i) => (
            <div key={l.id} className="grid grid-cols-[1.2fr_1fr] gap-3 items-end">
              <div className="text-[13px]">
                <div className="font-mono text-stone-200">{l.lotNo}</div>
                <div className="text-stone-500 text-[12px]">{fmt.qty(l.remaining)} {uom} on hand{l.expiryDate ? ` · expires ${l.expiryDate}` : ""}</div>
              </div>
              <Field label={i === 0 ? `Take (${uom})` : undefined}>
                <input inputMode="decimal" className={controlInset} value={qtys[i]} onChange={e => setQtys(q => q.map((v, k) => k === i ? e.target.value : v))} />
              </Field>
            </div>
          ))}
        </div>

        <div className="rounded-lg bg-stone-950 border border-stone-800 p-3 text-[13px] space-y-1">
          {preview ? (
            <>
              <div className="flex justify-between"><span className="text-stone-400">New lot quantity</span><span className="text-stone-100">{fmt.qty(preview.qty)} {uom}</span></div>
              <div className="flex justify-between"><span className="text-stone-400">Cost per {uom || "unit"} (weighted average)</span><span className="text-stone-100">{fmt.num2(preview.unitCost)}</span></div>
              <div className="flex justify-between"><span className="text-stone-400">Expiry (earliest of the lots)</span><span className="text-stone-100">{preview.expiryDate ?? "—"}</span></div>
              <div className="flex justify-between"><span className="text-stone-400">Age (oldest of the lots)</span><span className="text-stone-100">{preview.receivedDate ?? "—"}</span></div>
            </>
          ) : <div className="text-stone-500">{problem}</div>}
        </div>
      </div>
    </Drawer>
  );
}
