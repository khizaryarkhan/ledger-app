"use client";

/** "The customer approved it" said on an order or a dye lot. If lab dips are waiting for an answer, it asks which one was approved, so the yes is recorded once. */

import { useState, type ReactNode } from "react";
import { Button } from "@/components/ui";
import { Drawer, t } from "@/components/form-kit";
import { AnswerDrawer } from "@/components/samples/answer-drawer";
import { formatDateShort } from "@/lib/format";
import { dipName } from "@/lib/dyeing/lab-dips";
import type { OpenDip } from "@/lib/dyeing/lab-dips-server";

type Asked = { shade: string; shadeId?: string; dips: OpenDip[]; without: () => void };

export function useDipYes(onDone: (message: string, type?: string) => void): { ask: (c: { partyId: string; shadeId?: string | null; shade?: string }, without: () => void) => Promise<void>; dipDrawer: ReactNode } {
  const [asked, setAsked] = useState<Asked | null>(null);
  const [dipId, setDipId] = useState<string | null>(null);

  /** `without` records the yes with no lab dip behind it, as before. */
  async function ask(c: { partyId: string; shadeId?: string | null; shade?: string }, without: () => void) {
    const res = c.shadeId ? await fetch(`/api/customer-stock/lab-dips?partyId=${c.partyId}&shadeId=${c.shadeId}`).catch(() => null) : null;
    const dips = res?.ok ? (await res.json().catch(() => null))?.dips as OpenDip[] | undefined : undefined;
    // Not knowing is not the same as none waiting: a yes saved now would lose the lab dip behind it.
    if (c.shadeId && !dips) return onDone("Could not check which lab dips are waiting. Nothing was saved; try again.", "error");
    if (dips?.length) setAsked({ shade: c.shade ?? "this colour", shadeId: c.shadeId ?? undefined, dips, without }); else without();
  }

  const dipDrawer = dipId ? <AnswerDrawer dipId={dipId} choice="Approved" shadeId={asked?.shadeId} onClose={() => setDipId(null)} onDone={m => { setDipId(null); setAsked(null); onDone(m); }} />
    : asked ? (
      <Drawer title={`Which lab dip of ${asked.shade} was approved?`} size="lg" onClose={() => setAsked(null)}
        footer={<div className="flex justify-end gap-3"><Button variant="ghost" onClick={() => setAsked(null)}>Cancel</Button><Button variant="secondary" onClick={() => { setAsked(null); asked.without(); }}>None of these</Button></div>}>
        <p className={`${t.secondary} mb-3`}>Choosing it also keeps the approval and its formula. None of these marks the colour approved with no lab dip behind it.</p>
        <ul className="divide-y divide-stone-800 rounded-lg border border-stone-800">
          {asked.dips.map(d => (
            <li key={d.id} className="flex items-center gap-3 px-3 py-2.5">
              <span className="flex-1 text-[13px] text-stone-100">{d.sampleNo}: {dipName(d)}<span className="block text-[12px] text-stone-400">{[d.colour, d.sentDate ? `sent ${formatDateShort(d.sentDate)}` : "not marked as sent", d.swatchPlace && `swatch in ${d.swatchPlace}`].filter(Boolean).join(" · ")}</span></span>
              <Button size="sm" onClick={() => setDipId(d.id)}>This one</Button>
            </li>
          ))}
        </ul>
      </Drawer>
    ) : null;
  return { ask, dipDrawer };
}
