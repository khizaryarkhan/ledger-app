"use client";

/** The colour board: every open sample as a card, in the column of the work it waits for, the most urgent on top. */

import { useState } from "react";
import { Clock, MessageSquareReply, Scale } from "lucide-react";
import { Button } from "@/components/ui";
import { ColourFace, Plate, TestMarks } from "@/components/samples/colour-face";
import { fabricReceived } from "@/lib/dyeing/samples";
import { BOARD_STAGES, daysBetween, dueWords, firstFirst, nextStep, testProgress, type Step } from "@/lib/dyeing/sample-board";
import type { SampleRow } from "@/lib/dyeing/samples-server";

const DUE = { late: "font-semibold text-rose-400", soon: "font-semibold text-amber-400", ok: "text-stone-400" };
/** Cards drawn at first in one column: photos are only fetched for what is looked at. */
const FIRST = 40;

type Props = { rows: SampleRow[]; today: string; may: (duty: Step["duty"]) => boolean; onOpen: (id: string, start?: Step["start"]) => void };

export function SampleBoard({ rows, ...rest }: Props) {
  return (
    <div className="flex-1 overflow-auto p-4 lg:overflow-y-hidden">
      <div className="flex flex-col gap-4 lg:h-full lg:min-w-[1040px] lg:flex-row">
        {BOARD_STAGES.map(b => <Column key={b.key} label={b.label} empty={b.empty} rows={rows.filter(s => s.stage === b.key).sort(firstFirst(rest.today))} {...rest} />)}
      </div>
    </div>
  );
}

function Column({ label, empty, rows, ...rest }: Props & { label: string; empty: string }) {
  const [all, setAll] = useState(false), shown = all ? rows : rows.slice(0, FIRST);
  return (
    <section aria-label={`${label}, ${rows.length}`} className={`flex min-w-0 flex-1 flex-col rounded-lg bg-stone-900 border border-stone-800 ${rows.length ? "" : "hidden lg:flex"}`}>
      <h2 className="flex items-center justify-between px-3 py-2.5 text-[13px] font-semibold text-stone-100 shrink-0">{label}<span className="rounded-full bg-stone-800 px-2 py-0.5 text-[12px] font-medium tabular-nums text-stone-300">{rows.length}</span></h2>
      <div className="min-h-0 flex-1 space-y-3 px-2.5 pb-2.5 lg:overflow-y-auto">
        {shown.map(s => <SampleCard key={s.id} s={s} {...rest} />)}
        {!rows.length && <p className="px-1 py-6 text-center text-[12px] text-stone-400">{empty}</p>}
        {shown.length < rows.length && <Button size="sm" variant="secondary" className="w-full" onClick={() => setAll(true)}>Show {rows.length - shown.length} more</Button>}
      </div>
    </section>
  );
}

function SampleCard({ s, today, may, onOpen }: { s: SampleRow } & Omit<Props, "rows">) {
  const due = dueWords(s, today), step = nextStep(s), tests = testProgress(s), sent = s.stage === "answer" && s.sentOn ? daysBetween(s.sentOn, today) : null;
  return (
    <article className={`relative overflow-hidden rounded-lg border bg-stone-950 transition-shadow hover:shadow-lg focus-within:ring-1 focus-within:ring-stone-500 ${s.rush ? "border-amber-500" : "border-stone-700"}`}>
      <ColourFace s={s}><Plate>{s.sampleNo}</Plate>{s.rush && <Plate>Rush</Plate>}</ColourFace>
      <div className="space-y-2 p-3">
        <div>
          {/* The name opens the sample, and its click area is the whole card. */}
          <button type="button" onClick={() => onOpen(s.id)} className="block max-w-full truncate text-left text-[15px] font-semibold text-stone-100 outline-none after:absolute after:inset-0">{s.colour}</button>
          {s.colourRef && <p className="truncate text-[12px] text-stone-400">{s.colourRef}</p>}
        </div>
        <div className="text-[12px] text-stone-300">
          <p className="truncate font-medium">{s.partyName}{s.brand ? ` · ${s.brand}` : ""}</p>
          <p className="truncate text-stone-400" title={s.itemName ?? undefined}>{!s.hasFabric ? "Only a colour came" : s.itemName ?? (s.statedFabric ? `"${s.statedFabric}"` : "Fabric not known yet")}</p>
          {s.hasFabric && <p className="mt-0.5 flex items-center gap-1 tabular-nums"><Scale size={12} className="text-stone-400" aria-hidden />{fabricReceived(s) ?? <span className="text-amber-400">Weight not noted</span>}</p>}
        </div>
        {tests && (tests.done < tests.of || s.stage === "report") && <div className="space-y-1"><TestMarks {...tests} /><p className="text-[12px] text-stone-400">{tests.done} of {tests.of} tests done</p></div>}
        {s.customerSaid && <p className="flex items-start gap-1.5 text-[12px] font-semibold text-sky-400"><MessageSquareReply size={13} className="mt-0.5 shrink-0" aria-hidden />{s.customerSaid.text}</p>}
        {(due || sent !== null) && (
          <div className="flex flex-wrap items-center justify-between gap-x-3 text-[12px]">
            {due && <span className={`flex items-center gap-1 ${DUE[due.tone]}`}><Clock size={12} aria-hidden />{due.text}</span>}
            {sent !== null && <span className={sent >= 7 ? "font-semibold text-amber-400" : "text-stone-400"}>{sent < 1 ? "Sent today" : `Sent ${sent} ${sent === 1 ? "day" : "days"} ago`}</span>}
          </div>
        )}
        {step && may(step.duty) && <Button size="sm" variant="secondary" className="relative z-10 w-full" onClick={() => onOpen(s.id, step.start)}>{step.label}</Button>}
      </div>
    </article>
  );
}
