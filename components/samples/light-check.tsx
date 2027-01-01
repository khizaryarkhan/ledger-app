/** How a lab dip compares with its standard under each light, and a warning when it is right only in daylight. */

import { AlertTriangle } from "lucide-react";
import { USUAL_LIMIT, changesUnder, lightLabel, type LightDiff } from "@/lib/dyeing/lights";

/** What the customer asked for: the lights they judge under and the difference they accept. */
export type Judged = { light1: string | null; light2: string | null; tolerance: number | null };

export function LightCheck({ lights, judged }: { lights: LightDiff[]; judged: Judged }) {
  if (!lights.length) return null;
  const limit = judged.tolerance ?? USUAL_LIMIT, wrong = changesUnder(lights, judged.tolerance), theirs = [judged.light1, judged.light2];
  return (
    <div className="space-y-2">
      {wrong.length > 0 && (
        <p role="alert" className="flex items-start gap-2 rounded-md px-3 py-2 text-[13px] text-amber-400 ring-1 ring-amber-500">
          <AlertTriangle size={15} className="mt-0.5 shrink-0" aria-hidden />
          <span>Good in daylight, but not under {wrong.map(l => lightLabel(l.key).replace(/^./, c => c.toLowerCase())).join(" or ")}. Look at it under that light before you send it.</span>
        </p>
      )}
      <ul className="divide-y divide-stone-800 text-[13px]">
        {lights.map(l => (
          <li key={l.key} className="flex items-baseline gap-x-3 py-1.5">
            <span className="min-w-0 flex-1 sm:flex sm:items-baseline sm:gap-3">
            <span className="block flex-1 text-stone-200">{lightLabel(l.key)}{theirs.includes(l.key) && <span className="ml-2 text-[12px] font-semibold text-sky-400">the customer uses this</span>}</span>
            <span className="block text-stone-400">{l.words.startsWith("no") ? "too small to see" : l.words}</span>
            </span>
            <span className={`w-12 text-right font-semibold tabular-nums ${l.de > limit ? "text-amber-400" : "text-stone-100"}`}>{l.de.toFixed(2)}</span>
          </li>
        ))}
      </ul>
      <p className="text-[12px] text-stone-400">
        {judged.tolerance != null ? `The buyer accepts up to ${limit}.` : `Over ${USUAL_LIMIT} is marked, the usual limit. The buyer gave none.`}
        {theirs.includes("UV") && " UV cannot be worked out from a file: check it under the lamp."}
      </p>
    </div>
  );
}
