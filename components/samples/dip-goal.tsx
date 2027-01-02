"use client";

/** What a lab dip is dyed to match: the colour, the fabric it goes on, how the customer judges it and what they said last time. */

import { ColourFace } from "@/components/samples/colour-face";
import { Fact } from "@/components/samples/detail-parts";
import { t } from "@/components/form-kit";
import { DIP_REASONS, dipName } from "@/lib/dyeing/lab-dips";
import { lightsText, toleranceText } from "@/lib/dyeing/sample-request";
import type { DipRow } from "@/lib/dyeing/lab-dips-server";
import type { SampleRow } from "@/lib/dyeing/samples-server";

const SAID: Record<string, string> = { Adjust: "the customer wants it adjusted", Rejected: "the customer rejected it" };

export function DipGoal({ s, dips }: { s: SampleRow; dips: DipRow[] }) {
  // Newest first: the last thing the customer turned down is what this one has to put right.
  const last = dips.find(d => SAID[d.decision]), reason = last?.reason ? DIP_REASONS[last.reason]?.toLowerCase() ?? last.reason : null;
  return (
    <section aria-label="Colour to match" className="overflow-hidden rounded-lg border border-stone-800 sm:flex">
      <div className="shrink-0 sm:w-56 sm:border-r sm:border-stone-800 [&>div]:sm:h-full [&>div]:sm:min-h-[9rem] [&>div]:sm:border-b-0">{/* An earlier lab dip stands beside it only when it was measured: stripes say nothing. */}<ColourFace s={{ ...s, options: s.options.filter(o => o.hex) }} /></div>
      <div className="min-w-0 flex-1 space-y-3 p-4">
        <div>
          <p className="text-[12px] text-stone-400">Colour to match</p>
          <p className={`${t.pageTitle} break-words`}>{s.colour}</p>
          {s.colourRef && <p className="text-[13px] text-stone-300">{s.colourRef}</p>}
        </div>
        <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-[13px] lg:grid-cols-3">
          <Fact label="Customer">{s.partyName}</Fact>
          <Fact label="Fabric">{s.itemName}</Fact>
          <Fact label="Dye method">{s.processes?.join(", ")}</Fact>
          <Fact label="Judge under">{lightsText(s.light1, s.light2)}</Fact>
          <Fact label="Buyer's tolerance">{s.tolerance != null && `dE ${toleranceText(s.tolerance)}`}</Fact>
          <Fact label="Customer's swatch">{s.hasStandard ? s.standardPlace ?? "Received, place not noted" : "No swatch came"}</Fact>
        </dl>
        {last && <p className="text-[13px] font-semibold text-amber-400">{dipName(last)}: {SAID[last.decision]}{reason ? `, ${reason}` : ""}{last.answerNote ? `. "${last.answerNote}"` : ""}</p>}
        <p className={t.secondary}>A screen never shows a colour exactly. Match the swatch or the colour number.</p>
      </div>
    </section>
  );
}
