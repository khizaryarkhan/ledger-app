"use client";

/** What a lab keeps the same from one lab dip to the next, opened from the Formulas page: the chemicals for each dye type and the strength of each dye's bottle. */

import { useCallback, useEffect, useState } from "react";
import { ChevronRight, Plus } from "lucide-react";
import { Button } from "@/components/ui";
import { Drawer, Section, t } from "@/components/form-kit";
import { Strengths } from "@/components/chemical-sets/strengths";
import { SetDrawer } from "@/components/chemical-sets/set-drawer";
import { bandLabel, type ChemicalSet } from "@/lib/dyeing/chemical-sets";

export function SetsDrawer({ onClose }: { onClose: () => void }) {
  const [sets, setSets] = useState<ChemicalSet[] | null>(null);
  const [open, setOpen] = useState<ChemicalSet | "new" | null>(null);
  const [say, setSay] = useState<{ text: string; bad?: boolean } | null>(null);
  const load = useCallback(() => fetch("/api/customer-stock/chemical-sets").then(r => (r.ok ? r.json() : Promise.reject())).then(setSets).catch(() => setSay({ text: "Could not load the sets.", bad: true })), []);
  useEffect(() => { void load(); }, [load]);
  return (
    <>
      <Drawer title="Lab standards" size="lg" onClose={onClose} subtitle="Typed once here, filled into every lab dip."
        footer={<div className="flex items-center justify-end gap-3">{say && <p role="status" className={`mr-auto text-[12px] ${say.bad ? "text-rose-400" : "text-emerald-400"}`}>{say.text}</p>}<Button variant="ghost" onClick={onClose}>Close</Button><Button icon={Plus} onClick={() => setOpen("new")}>New set</Button></div>}>
        <div className="space-y-7">
        <Section title="Salt, soda and water" desc="One set for each dye type.">
        {sets === null ? <p className={t.secondary}>Loading…</p> : !sets.length ? (
          <div className="rounded-lg border border-stone-800 p-4 text-[13px] text-stone-300">
            <p className={t.heading}>No sets yet</p>
            <p className="mt-1">The colour decides the dyes. Salt, soda and water mostly follow the dye type and how much dye there is. Make one set for each dye type, such as Reactive on cotton, and the lab stops typing them.</p>
          </div>
        ) : (
          <ul className="divide-y divide-stone-800 rounded-lg border border-stone-800">
            {sets.map(s => (
              <li key={s.id}><button type="button" onClick={() => setOpen(s)} className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-stone-800">
                <span className="min-w-0 flex-1"><span className="block text-[13px] font-semibold text-stone-100">{s.name}</span>
                  <span className="block text-[12px] text-stone-400">{[s.process ?? "No dye method", `${s.lines.length} chemical${s.lines.length === 1 ? "" : "s"}`, s.ratio && `water 1 to ${s.ratio}`, [...s.limits, 0].map((_, i) => bandLabel(s.limits, i)).join(", ")].filter(Boolean).join(" · ")}</span></span>
                <ChevronRight size={15} aria-hidden className="shrink-0 text-stone-500" />
              </button></li>
            ))}
          </ul>
        )}
        </Section>
        <Section title="Solution of each dye" desc="How strong the lab makes up each bottle. 1% is 1 g of dye in 100 ml of water."><Strengths onSaved={() => {}} /></Section>
        </div>
      </Drawer>
      {open && <SetDrawer set={open === "new" ? null : open} onClose={() => setOpen(null)} onSaved={(_s, text) => { setOpen(null); setSay({ text }); void load(); }} />}
    </>
  );
}
