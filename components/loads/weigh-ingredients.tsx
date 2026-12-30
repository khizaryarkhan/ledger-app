"use client";

/**
 * What was actually weighed, lot by lot, for a load that has a formula. Each ingredient shows the planned quantity and our own lots that can
 * give it; the operator enters what came from each (or takes the suggestion: earliest expiry first). Saving records it; using the load's
 * ingredients up then takes exactly those lots and quantities. An ingredient left blank is used up at the plan. A quantity far from the plan
 * is flagged, never blocked: the goods are already in the bath.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui";
import { controlInset, th } from "@/components/form-kit";
import { fmt, formatDate } from "@/lib/format";
import { ScaleBar } from "@/components/loads/scale-bar";
import { useScale } from "@/components/loads/use-scale";
import { weightFor } from "@/lib/dyeing/scale";
import { suggestPicks, varianceOf } from "@/lib/dyeing/consumption";
import { dropWaiting, fingerprint, keepWaiting, readWaiting, WAITING_CHANGED } from "@/lib/dyeing/waiting-weights";

export type IngredientLine = {
  itemId: string; itemName: string; qty: number; baseUom: string | null; onHand: number; short: number;
  weighed: { qty: number; picks: { lotId: string; qty: number }[] } | null;
  variance: { delta: number; pct: number | null; warn: boolean } | null;
  lots: { lotId: string; lotNo: string | null; available: number; expiryDate: string | null; receivedDate: string | null; supplierBatchNo: string | null }[];
};

export function WeighIngredients({ id, lines, call, onSaved }: {
  id: string;
  lines: IngredientLine[];
  call: (url: string, method: string, body?: unknown) => Promise<any>;
  onSaved: () => void;
}) {
  // take[itemId][lotId] = the text in that lot's box, starting from what was saved before
  const initial = useMemo(() => {
    const t: Record<string, Record<string, string>> = {};
    for (const l of lines) { t[l.itemId] = {}; for (const p of l.weighed?.picks ?? []) t[l.itemId][p.lotId] = String(p.qty); }
    // Weights typed on this device and not sent yet come before what the server knows.
    const kept = typeof window === "undefined" ? undefined : readWaiting().find(w => w.batchId === id);
    for (const l of kept?.lines ?? []) if (t[l.itemId]) t[l.itemId] = Object.fromEntries(l.picks.map(p => [p.lotId, String(p.qty)]));
    return t;
  }, [lines, id]);
  const [take, setTake] = useState(initial);
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const saved = useRef(onSaved); saved.current = onSaved;
  const held = useRef(false);
  // Weights kept here during an internet drop have gone: say so, and read again what the server holds.
  useEffect(() => {
    held.current = readWaiting().some(w => w.batchId === id);
    const look = () => {
      const now = readWaiting().some(w => w.batchId === id);
      if (held.current && !now) { setNote("Weights saved."); saved.current(); }
      held.current = now;
    };
    window.addEventListener(WAITING_CHANGED, look);
    return () => window.removeEventListener(WAITING_CHANGED, look);
  }, [id]);
  const scale = useScale();
  const fromScale = (l: IngredientLine, lotId: string) => {
    const got = weightFor(scale.steady, l.baseUom);
    if ("why" in got) return setNote(`${l.itemName}: ${got.why}`);
    set(l.itemId, lotId, String(got.qty));
    setNote(`${l.itemName}: ${fmt.qty(got.qty)} ${l.baseUom ?? ""} taken from the scale. Save when everything is weighed.`);
  };

  const total = (itemId: string) => Object.values(take[itemId] ?? {}).reduce((s, v) => s + (Number(v) > 0 ? Number(v) : 0), 0);
  const set = (itemId: string, lotId: string, v: string) => { setNote(null); setTake(t => ({ ...t, [itemId]: { ...(t[itemId] ?? {}), [lotId]: v } })); };
  const planOf = (l: IngredientLine) => Object.fromEntries(
    suggestPicks(l.qty, l.lots.map(x => ({ lotId: x.lotId, available: x.available, expiryDate: x.expiryDate, receivedDate: x.receivedDate }))).picks.map(p => [p.lotId, String(p.qty)]));
  const suggest = (l: IngredientLine) => { setNote(null); setTake(t => ({ ...t, [l.itemId]: planOf(l) })); };
  /** Every ingredient nothing was typed for yet; what was weighed already stays. */
  const suggestAll = () => { setNote(null); setTake(t => Object.fromEntries(lines.map(l => [l.itemId, total(l.itemId) > 0 ? t[l.itemId] ?? {} : planOf(l)]))); };
  const clear = (itemId: string) => { setNote(null); setTake(t => ({ ...t, [itemId]: {} })); };

  async function save() {
    setSaving(true);
    const body = lines
      .map(l => ({ itemId: l.itemId, picks: Object.entries(take[l.itemId] ?? {}).filter(([, v]) => Number(v) > 0).map(([lotId, v]) => ({ lotId, qty: Number(v) })) }))
      .filter(x => x.picks.length);
    let r: any;
    try { r = await call(`/api/production/batches/${id}/ingredients`, "PUT", { lines: body }); }
    catch {
      keepWaiting({ batchId: id, lines: body, before: fingerprint(lines.map(l => ({ itemId: l.itemId, picks: l.weighed?.picks ?? [] }))) });
      setSaving(false); setNote("No internet. The weights are kept on this device and are sent when it returns.");
      return;
    }
    setSaving(false);
    if (r) { dropWaiting(id); setNote(body.length ? "Weights saved. They are used when the ingredients are used up." : "Cleared: the plan will be used."); onSaved(); }
  }

  return (
    <div className="space-y-3">
      <ScaleBar scale={scale} />
      {lines.length > 1 && lines.some(l => !total(l.itemId) && l.lots.length > 0) && (
        <div className="flex items-center gap-3">
          <Button variant="secondary" onClick={suggestAll}>Fill all from the plan</Button>
          <span className="text-[12px] text-stone-400">Then change only what weighed differently.</span>
        </div>
      )}
      {lines.map(l => {
        const sum = total(l.itemId);
        const v = sum > 0 ? varianceOf(l.qty, sum) : null;
        return (
          <div key={l.itemId} className="rounded-lg border border-stone-800 overflow-hidden">
            <div className="flex flex-wrap items-center gap-3 px-3 py-2 border-b border-stone-800">
              <span className="text-[13px] text-stone-200 font-medium">{l.itemName}</span>
              <span className="text-[12px] text-stone-400">plan {fmt.qty(l.qty)} {l.baseUom ?? ""}</span>
              <span className={`text-[12px] ${sum > 0 ? "text-stone-200" : "text-stone-500"}`}>{sum > 0 ? `weighed ${fmt.qty(sum)} ${l.baseUom ?? ""}` : "not weighed: the plan is used"}</span>
              {v && v.pct != null && Math.abs(v.delta) > 0 && (
                <span className={`text-[12px] ${v.warn ? "text-amber-400" : "text-stone-400"}`}>{v.delta > 0 ? "+" : ""}{fmt.qty(v.delta)} ({v.pct > 0 ? "+" : ""}{fmt.qty(v.pct)} %){v.warn ? " · well off the plan" : ""}</span>
              )}
              <span className="ml-auto flex gap-2">
                <Button variant="ghost" onClick={() => suggest(l)} disabled={!l.lots.length}>Suggest from plan</Button>
                {sum > 0 && <Button variant="ghost" onClick={() => clear(l.itemId)}>Clear</Button>}
              </span>
            </div>
            {l.lots.length === 0
              ? <p className="px-3 py-2 text-[12px] text-amber-400">No stock of this in your own lots. Receive it first.</p>
              : (
                <table className="w-full text-[12px]">
                  <thead><tr className="border-b border-stone-800"><th className={th}>Lot</th><th className={th}>Expires</th><th className={`${th} text-right`}>Free</th><th className={`${th} text-right w-32`}>Took</th></tr></thead>
                  <tbody>
                    {l.lots.map(o => {
                      const val = take[l.itemId]?.[o.lotId] ?? "";
                      const over = Number(val) > o.available + 1e-6;
                      return (
                        <tr key={o.lotId} className="border-b border-stone-800/60 last:border-0">
                          <td className="px-2.5 py-1 font-mono text-stone-200">{o.lotNo}{o.supplierBatchNo ? <span className="text-stone-500"> ({o.supplierBatchNo})</span> : null}</td>
                          <td className="px-2.5 py-1 text-stone-400">{o.expiryDate ? formatDate(o.expiryDate) : "—"}</td>
                          <td className="px-2.5 py-1 text-right tabular-nums text-stone-300">{fmt.qty(o.available)}</td>
                          <td className="px-2 py-1"><div className="flex gap-1.5">{scale.on && <Button variant="secondary" aria-label={`Take ${l.itemName} from the scale, lot ${o.lotNo ?? ""}`} onClick={() => fromScale(l, o.lotId)}>Take</Button>}<input inputMode="decimal" aria-label={`${l.itemName}, lot ${o.lotNo ?? ""}`} className={`${controlInset} text-right tabular-nums ${over ? "border-rose-700" : ""}`} value={val} title={over ? `Only ${fmt.qty(o.available)} is free in this lot.` : undefined} onChange={e => set(l.itemId, o.lotId, e.target.value)} /></div></td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
          </div>
        );
      })}
      <div className="flex items-center gap-3">
        <Button onClick={save} disabled={saving}>Save weights</Button>
        <span className="text-[12px] text-stone-400">{note ?? "Leave an ingredient blank to use the plan from the oldest lot."}</span>
      </div>
    </div>
  );
}
