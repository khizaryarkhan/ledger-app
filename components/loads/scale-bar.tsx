"use client";

/** The scale beside the weighing list: connect it once, then see what it shows. */

import { Scale as ScaleIcon } from "lucide-react";
import { Button } from "@/components/ui";
import { SelectField } from "@/components/form-kit";
import { fmt } from "@/lib/format";
import { SPEEDS, type Scale } from "@/components/loads/use-scale";

export function ScaleBar({ scale: s }: { scale: Scale }) {
  if (!s.supported) return null;   // the browser cannot reach a scale: weights are typed, as before
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-lg border border-stone-800 px-3 py-2">
      <ScaleIcon size={16} className="text-stone-400" />
      {s.on ? (
        <>
          <span role="status" className={`text-[20px] font-semibold tabular-nums ${s.steady ? "text-emerald-400" : "text-stone-300"}`}>{s.now ? `${fmt.qty(s.now.value)} ${s.now.unit}` : "—"}</span>
          <span className="text-[12px] text-stone-400">{!s.now ? "Waiting for the scale. If nothing comes, try another speed or press Print on the scale." : s.steady ? "Still. Press Take on the lot it came from." : "Moving…"}</span>
          <Button variant="ghost" className="ml-auto" onClick={() => void s.disconnect()}>Disconnect</Button>
        </>
      ) : (
        <>
          <Button variant="secondary" onClick={() => void s.connect()}>Connect a scale</Button>
          <div className="w-28"><SelectField inset aria-label="Scale speed (baud)" value={String(s.speed)} onChange={e => s.setSpeed(Number(e.target.value))}>{SPEEDS.map(x => <option key={x} value={x}>{x} baud</option>)}</SelectField></div>
          <span className="text-[12px] text-stone-400">Optional. Weights can always be typed.</span>
        </>
      )}
      {s.err && <p role="alert" className="w-full text-[12px] text-rose-400">{s.err}</p>}
    </div>
  );
}
