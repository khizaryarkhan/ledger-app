"use client";

/** Colours dyed before that are worth starting from: why each is here, its formula, and how it turned out in bulk. */

import { useEffect, useState } from "react";
import { AlertTriangle, FlaskConical, Image as ImageIcon } from "lucide-react";
import { Button } from "@/components/ui";
import { ShadeDot } from "@/components/shade-name";
import { t } from "@/components/form-kit";
import { fmt, formatDateShort } from "@/lib/format";
import { FABRIC_NOTE, whyMatched } from "@/lib/dyeing/colour-memory";
import { labFigure } from "@/lib/dyeing/lab-dips";
import type { ColourMemory } from "@/lib/dyeing/colour-memory-server";

export type MemoryMatch = ColourMemory["matches"][number];

/** `query` is the address of the question. Changing it, or `stamp`, asks again. */
export function MemoryMatches({ query, stamp, onUse, onRead }: { query: string; stamp?: number; onUse?: (m: MemoryMatch) => void; /** Offered while the colour has not been read. */ onRead?: () => void }) {
  const [got, setGot] = useState<{ query: string; data: ColourMemory } | null>(null);
  const [err, setErr] = useState("");
  useEffect(() => {
    let stale = false;
    setErr("");
    fetch(`/api/customer-stock/colour-memory?${query}`).then(async r => {
      const d = await r.json().catch(() => null);
      if (stale) return;
      if (!r.ok || !d?.matches) setErr(d?.error || "Could not look through the colours."); else setGot({ query, data: d });
    }).catch(() => { if (!stale) setErr("Could not look through the colours."); });
    return () => { stale = true; };
  }, [query, stamp]);

  if (err) return <p role="alert" className="text-[13px] text-rose-400">{err}</p>;
  if (!got || got.query !== query) return <p className={t.secondary}>Looking through the colours you have dyed…</p>;
  const d = got.data;
  return (
    <div className="space-y-3">
      {onRead && !d.wanted.read && (
        <div className="flex flex-wrap items-center gap-3 rounded-lg border border-stone-800 px-3 py-2.5">
          <p className="flex-1 min-w-[12rem] text-[13px] text-stone-300">Read the swatch to find colours by how near they are, not only by name.</p>
          <Button size="sm" variant="secondary" onClick={onRead}>Read the swatch</Button>
        </div>
      )}
      {!d.matches.length ? (
        <p className={t.secondary}>{d.known ? `None of the ${d.known} colours you have dyed is near this one. It will be remembered once it is approved.` : "Nothing to remember yet. Every colour a customer approves, and every batch dyed with a formula, is added here by itself."}</p>
      ) : (
        <ul className="space-y-2">{d.matches.map(m => <Match key={m.key} m={m} onUse={onUse} fabricKnown={d.wanted.fabric} />)}</ul>
      )}
      {d.matches.length > 0 && <p className={t.secondary}>From {d.known} colour{d.known === 1 ? "" : "s"} dyed before, {d.measured} of them measured. Always judge on the swatch, never on a screen.</p>}
    </div>
  );
}

function Match({ m, onUse, fabricKnown }: { m: MemoryMatch; onUse?: (m: MemoryMatch) => void; fabricKnown: boolean }) {
  const doubt = m.kind === "guide" || m.otherwise || m.doubtful, best = m.kind === "done" && !doubt;
  return (
    <li className={`rounded-lg border px-3 py-3 ${best ? "border-emerald-500" : "border-stone-800"}`}>
      <div className="flex flex-wrap items-start gap-3">
        <ShadeDot colour={m.colour} depth={m.depth} size={28} />
        <div className="min-w-[12rem] flex-1">
          <p className={`text-[12px] font-semibold ${best ? "text-emerald-400" : doubt ? "text-amber-400" : "text-sky-400"}`}>{whyMatched(m)}</p>
          <p className="text-[15px] font-semibold text-stone-100">{m.shade}{m.colourRef && <span className="ml-2 text-[12px] font-normal text-stone-400">{m.colourRef}</span>}</p>
          <p className="text-[12px] text-stone-400">{[m.fabric, fabricKnown && FABRIC_NOTE[m.fit], m.customer ?? "Another customer"].filter(Boolean).join(" · ")}</p>
        </div>
        {m.de != null && m.kind !== "guide" && (
          <div className="text-right">
            <p className="text-[18px] font-semibold tabular-nums text-stone-100">{m.de.toFixed(2)}</p>
            <p className="text-[12px] text-stone-400">{m.words?.startsWith("no") ? "difference" : `it is ${m.words}`}</p>
          </div>
        )}
        {/* Another fibre takes other dyes: it can be read, not started from. */}
        {onUse && m.kind !== "guide" && <Button size="sm" variant={best ? "primary" : "secondary"} icon={FlaskConical} onClick={() => onUse(m)}>Start from this</Button>}
      </div>
      <p className="mt-2 text-[13px] text-stone-200">{m.formula}{m.retired ? " (retired)" : ""}: {!m.lines.length ? "no ingredients on record" : m.lines.map(l => `${l.name} ${labFigure(l.amount)}${l.basis === "pct_weight" ? "%" : ` ${l.unit ?? ""} per litre`}`).join(" · ")}</p>
      <Bulk m={m} />
      <p className="mt-1 text-[12px] text-stone-400">
        {[m.dip ? `Approved in round ${m.dip.round}${m.on ? `, ${formatDateShort(m.on)}` : ""}` : "Never had a lab dip here", m.dip?.swatchPlace && `swatch in ${m.dip.swatchPlace}`,
          m.readFrom === "swatch" && "compared with its swatch, as the lab dip was not measured"].filter(Boolean).join(" · ")}
        {m.dip?.photoOf && <a className="ml-2 inline-flex items-center gap-1 text-sky-400 hover:underline" href={`/api/customer-stock/lab-dips/${m.dip.photoOf}/photo`} target="_blank" rel="noopener noreferrer"><ImageIcon size={12} /> Photo</a>}
      </p>
      {[m.bulk && !m.bulk.right && m.bulk.judged > 0 && "It has never come out right first time in bulk", m.dip?.withdrawn && `The customer's approval was withdrawn: ${m.dip.withdrawn}`, m.otherSetup && "Measured with other instrument settings, so the difference may not be real"].filter(Boolean).map((w, i) => (
        <p key={i} className="mt-1 flex items-center gap-1.5 text-[12px] text-amber-400"><AlertTriangle size={12} /> {w}</p>
      ))}
    </li>
  );
}

/** One block per batch while they can be counted by eye, then the figure alone. */
function Bulk({ m }: { m: MemoryMatch }) {
  const b = m.bulk;
  if (!b) return <p className="mt-2 text-[12px] text-stone-400">Not dyed in bulk yet.</p>;
  const missed = b.judged - b.right, waiting = b.batches - b.judged, SHOWN = 20;
  return (
    <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-stone-300">
      {b.batches <= SHOWN && (
        <span aria-hidden className="flex gap-0.5">
          {Array.from({ length: b.batches }, (_, i) => <span key={i} className={`h-3 w-2 rounded-sm ${i < b.right ? "bg-emerald-500" : i < b.right + missed ? "bg-amber-500" : "bg-stone-600"}`} />)}
        </span>
      )}
      <span>{b.judged ? `${b.right} of ${b.judged} bulk batch${b.judged === 1 ? "" : "es"} right first time` : `${b.batches} bulk batch${b.batches === 1 ? "" : "es"}`}{waiting && b.judged ? `, ${waiting} on hold` : ""}</span>
      {b.uom !== null && <span className="text-stone-400">{fmt.weight(b.qty)} {b.uom}</span>}
      {b.last && <span className="text-stone-400">last on {formatDateShort(b.last)}</span>}
      {b.topped > 0 && <span className="text-amber-400">dye added at the bath in {b.topped}</span>}
      {b.causes.length > 0 && <span className="text-amber-400">{b.causes.join(", ")}</span>}
    </div>
  );
}
