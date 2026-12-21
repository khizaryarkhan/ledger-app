"use client";

/**
 * "Scan a lot": a text field a barcode scanner (a keyboard to the browser) or a person can type a lot number into. Enter
 * resolves it through GET /api/inventory/lot-lookup and hands the lot to the screen, which decides what that means there
 * (add a transfer line, jump to a count row, use it for a production order). The screen may answer with a message when it
 * cannot use the lot ("not at this location"); it is shown here, next to the field.
 *
 * A scan of the internal lot number names exactly one lot. A supplier's batch or a customer's lot number may name several:
 * they are offered as buttons, never guessed.
 */

import { useRef, useState } from "react";
import { ScanLine } from "lucide-react";
import { controlInset } from "@/components/form-kit";
import { normaliseScan } from "@/lib/inventory/lot-labels";
import type { LotLookup, LotLookupRow } from "@/lib/inventory/lot-labels-server";

type Handler = (lot: LotLookupRow) => string | void | Promise<string | void>;

export function ScanLotInput({ onLot, placeholder = "Scan or type a lot number", autoFocus = false }: { onLot: Handler; placeholder?: string; autoFocus?: boolean }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [choices, setChoices] = useState<LotLookupRow[]>([]);
  const ref = useRef<HTMLInputElement>(null);

  async function use(lot: LotLookupRow) {
    const problem = await onLot(lot);
    setChoices([]);
    setMsg(problem ? { ok: false, text: problem } : { ok: true, text: `${lot.lotNo ?? "Lot"} · ${lot.itemName}` });
  }

  async function submit() {
    const code = normaliseScan(text);
    if (!code || busy) return;
    setBusy(true); setMsg(null); setChoices([]);
    try {
      const r = await fetch(`/api/inventory/lot-lookup?code=${encodeURIComponent(code)}`);
      const d: (LotLookup & { error?: string }) | null = await r.json().catch(() => null);
      if (!r.ok || !d) setMsg({ ok: false, text: d?.error || "Could not look that lot up." });
      else if (d.lots.length === 0) setMsg({ ok: false, text: `No lot numbered ${code}.` });
      else if (d.lots.length === 1) await use(d.lots[0]);
      else { setChoices(d.lots); setMsg({ ok: false, text: `${d.lots.length} lots carry ${d.matchedOn === "supplier_batch" ? "that supplier batch" : "that number"}. Choose one.` }); }
    } finally {
      setBusy(false); setText(""); ref.current?.focus();
    }
  }

  return (
    <div>
      <div className="relative">
        <ScanLine size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-stone-500 pointer-events-none" />
        <input
          ref={ref} autoFocus={autoFocus} value={text} disabled={busy}
          onChange={e => setText(e.target.value)}
          // A scanner types the code and presses Enter; preventDefault so it never submits an enclosing form.
          onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); void submit(); } }}
          placeholder={placeholder} aria-label="Scan a lot"
          className={`${controlInset} pl-8 font-mono`}
        />
      </div>
      {msg && <p className={`text-[12px] mt-1 ${msg.ok ? "text-emerald-400" : "text-amber-400"}`}>{msg.text}</p>}
      {choices.length > 0 && (
        <div className="mt-1 flex flex-wrap gap-1.5">
          {choices.map(c => (
            <button key={c.id} type="button" onClick={() => void use(c)} className="text-[12px] rounded-md border border-stone-700 px-2 py-1 text-stone-200 hover:border-stone-500">
              {c.lotNo ?? "Lot"} · {c.itemName} · {c.remainingQty} {c.baseUom ?? ""}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
