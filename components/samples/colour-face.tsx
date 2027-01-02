"use client";

/**
 * The colour a sample asks for, shown large enough to know the job by: the photo of the swatch, else what its colour file measured, else the basic
 * colour, which says so. The newest lab dips stand beside it. A screen never shows a colour exactly, so this is for finding, not for matching.
 */

import { useState } from "react";
import { Check } from "lucide-react";
import { ShadeDot, shadeTone } from "@/components/shade-name";
import type { SampleRow } from "@/lib/dyeing/samples-server";

type Look = Pick<SampleRow, "kind" | "colour" | "colourFamily" | "depth" | "shadeId" | "shadeImage" | "wantedHex" | "options" | "round">;
/** Nothing is known of this colour: a pattern nobody can take for one. */
const HATCH = { backgroundImage: "repeating-linear-gradient(135deg, rgb(var(--st-700)) 0 6px, rgb(var(--st-800)) 6px 12px)" };
/** Writing that can be read on any colour, in either theme. */
const PLATE = { backgroundColor: "rgba(255,255,255,0.92)", color: "#1c1917" };
export const Plate = ({ children, title }: { children: React.ReactNode; title?: string }) => <span title={title} style={PLATE} className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium leading-tight">{children}</span>;

function useWanted(s: Look) {
  const [broken, setBroken] = useState(false);
  const photo = s.shadeImage && !broken ? `/api/customer-stock/shades/${s.shadeId}/photo` : null, tone = s.wantedHex ?? shadeTone(s.colourFamily, s.depth);
  return { photo, tone, setBroken, from: photo ? "Photo of the swatch" : s.wantedHex ? "Measured colour" : tone ? "Basic colour, not the exact one" : s.kind === "test" ? "No colour to match" : "No colour on file" };
}

export function ColourFace({ s, children }: { s: Look; children?: React.ReactNode }) {
  const { photo, tone, setBroken, from } = useWanted(s);
  return (
    <div className="relative flex h-24 overflow-hidden border-b border-stone-700" role="img" aria-label={`${s.colour}. ${from}.${s.options.length ? ` Lab dips beside it: ${s.options.map(o => o.option).join(", ")}.` : ""}`}>
      <div className="relative min-w-0 flex-[2]" style={tone ? { backgroundColor: tone } : HATCH}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {photo && <img src={photo} alt="" loading="lazy" onError={() => setBroken(true)} className="absolute inset-0 h-full w-full object-cover" />}
        {!photo && !s.wantedHex && <div className="absolute bottom-2 left-2"><Plate title={from}>{tone ? "Basic colour" : s.kind === "test" ? "Testing only" : "No colour yet"}</Plate></div>}
      </div>
      {s.options.map(o => (
        <div key={o.option} className="relative min-w-0 flex-1 border-l-2 border-stone-900" style={o.hex ? { backgroundColor: o.hex } : HATCH}>
          <div className="absolute bottom-2 left-1.5"><Plate title={`Lab dip ${o.option}, round ${s.round}${o.hex ? "" : ", not measured"}`}>{o.option}{o.decision === "Approved" && <Check size={11} strokeWidth={3} />}</Plate></div>
        </div>
      ))}
      <div className="absolute inset-x-2 top-2 flex items-start justify-between gap-1">{children}</div>
    </div>
  );
}

/** The same, small, for a row of the list. */
export function ColourChip({ s }: { s: Look }) {
  const { photo, tone, setBroken, from } = useWanted(s);
  if (!photo && !s.wantedHex && tone) return <ShadeDot colour={s.colourFamily} depth={s.depth} size={28} />;
  return (
    <span title={from} className="inline-block h-7 w-7 shrink-0 overflow-hidden rounded-full border border-stone-600" style={tone ? { backgroundColor: tone } : HATCH}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {photo && <img src={photo} alt="" loading="lazy" onError={() => setBroken(true)} className="h-full w-full object-cover" />}
    </span>
  );
}

/** Tests asked for, a mark for each, filled when it is in. */
export function TestMarks({ done, of }: { done: number; of: number }) {
  return <span className="flex gap-0.5" aria-hidden>{Array.from({ length: of }, (_, i) => <span key={i} className={`h-1.5 min-w-1 flex-1 rounded-full ${i < done ? "bg-emerald-500" : "bg-stone-700"}`} />)}</span>;
}
