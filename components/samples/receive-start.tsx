"use client";

/** Receive: one door for the two things a customer sends. Bulk goods are counted and weighed; a sample goes to the lab. */

import { useRef, useState } from "react";
import { ReceiveDrawer } from "@/components/customer-stock/receive-drawer";
import { askConfirm } from "@/lib/dialogs";
import { SampleDrawer } from "@/components/samples/sample-drawer";

type Kind = "bulk" | "sample";
const KINDS: { key: Kind; label: string; detail: string }[] = [
  { key: "bulk", label: "Bulk fabric", detail: "To be dyed: rolls and weights against a gate pass" },
  { key: "sample", label: "Sample", detail: "To be tested and matched: goes to the lab" },
];

export function ReceiveStart({ card, onClose, onDone }: { card?: string | null; onClose: () => void; onDone: (summary: string) => void }) {
  const [kind, setKind] = useState<Kind>("bulk");
  const typed = useRef(false);
  async function choose(next: Kind) {
    if (next === kind) return;
    if (typed.current && !await askConfirm("Switch the form? What you have entered here will be cleared.")) return;
    typed.current = false; setKind(next);
  }
  const top = (
    <div role="group" aria-label="What arrived" className="grid grid-cols-2 gap-2">
      {KINDS.map(k => (
        <button key={k.key} type="button" aria-pressed={kind === k.key} onClick={() => choose(k.key)}
          className={`rounded-lg px-3 py-2.5 text-left ring-1 ${kind === k.key ? "ring-emerald-500 bg-stone-800" : "ring-stone-700 hover:bg-stone-800"}`}>
          <span className="block text-[13px] font-semibold text-stone-100">{k.label}</span>
          <span className="block text-[12px] text-stone-400">{k.detail}</span>
        </button>
      ))}
    </div>
  );
  return (
    <div className="contents" onChange={() => { typed.current = true; }}>
      {kind === "bulk" ? <ReceiveDrawer card={card} top={top} onClose={onClose} onDone={onDone} /> : <SampleDrawer top={top} onClose={onClose} onDone={onDone} />}
    </div>
  );
}
