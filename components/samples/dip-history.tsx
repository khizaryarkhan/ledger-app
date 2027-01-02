"use client";

/** Every lab dip of a sample, newest round first, with what it was dyed with and what the customer said. */

import { useState } from "react";
import { Image as ImageIcon, Printer, ScanLine, Trash2 } from "lucide-react";
import { Button } from "@/components/ui";
import { LightCheck, type Judged } from "@/components/samples/light-check";
import { FileDetails } from "@/components/colour-memory/file-details";
import { machineText, otherMachine } from "@/lib/dyeing/qtx-file";
import { ReadingDrawer } from "@/components/samples/reading-drawer";
import { formatDateShort } from "@/lib/format";
import { DECISION_LABEL, DIP_REASONS, dipName, labFigure } from "@/lib/dyeing/lab-dips";
import { replyText } from "@/lib/dyeing/customer-window";
import type { DipRow } from "@/lib/dyeing/lab-dips-server";

const link = "whitespace-nowrap inline-flex items-center gap-1 text-[12px] text-sky-400 hover:underline";

export function DipHistory({ dips, live, onAnswer, onRemove, onPhoto, onChanged, judged }: { judged: Judged; dips: DipRow[]; live: boolean; onAnswer: (d: DipRow) => void; onRemove: (d: DipRow) => void; onPhoto: (d: DipRow, file: File) => void; onChanged: (message: string) => void }) {
  const [reading, setReading] = useState<DipRow | null>(null);
  return (
    <>
    <ul className="divide-y divide-stone-800 rounded-lg border border-stone-800 text-[13px]">
      {dips.map(d => {
        const waiting = d.decision === "Pending";
        return (
          <li key={d.id} className="px-3 py-2.5 space-y-1">
            <div className="flex items-start gap-3">
              <p className="flex-1 text-stone-100 font-semibold">{dipName(d)}
                <span className={`ml-2 font-normal ${d.decision === "Approved" ? "text-emerald-400" : waiting ? "text-stone-300" : "text-stone-400"}`}>
                  {waiting && !d.sentDate ? "Not sent yet" : DECISION_LABEL[d.decision]}{d.reason ? `: ${DIP_REASONS[d.reason]?.toLowerCase() ?? d.reason}` : ""}{d.approvalNo && d.decision === "Approved" ? ` as ${d.approvalNo}` : ""}
                </span>
              </p>
              {/* Nobody can answer a lab dip they have not been sent. */}
              {live && d.decision !== "Approved" && (!waiting || d.sentDate || d.reply) && <Button size="sm" variant="secondary" onClick={() => onAnswer(d)}>{waiting ? "Record the answer" : "Change the answer"}</Button>}
            </div>
            <p className="text-stone-300">{d.recipe.lines.map(l => `${l.itemName} ${labFigure(l.amount)}${l.basis === "pct_weight" ? "%" : ` ${l.unit ?? l.uom ?? ""} per litre`}`).join(" · ")}</p>
            <p className="text-[12px] text-stone-400">
              {[`on ${labFigure(d.recipe.grams)} g${d.recipe.ratio ? `, 1 to ${labFigure(d.recipe.ratio)}` : ""}`, d.sentDate && `sent ${formatDateShort(d.sentDate)}`, d.decidedOn && `answered ${formatDateShort(d.decidedOn)}${d.saidBy ? ` by ${d.saidBy}` : ""}`,
                d.recipe.startName && `from ${d.recipe.startName}`, d.formula && `formula ${d.formula}`, d.swatchPlace && `swatch in ${d.swatchPlace}`].filter(Boolean).join(" · ")}
            </p>
            {d.reply && <p className="text-[13px] font-semibold text-sky-400">{replyText(d.reply)} on their page, {formatDateShort(new Date(d.reply.at))}{d.reply.note ? `: "${d.reply.note}"` : ""}</p>}
            {d.reading && <div className="rounded-md border border-stone-800 px-3 py-2"><p className="mb-1 text-[12px] text-stone-400">Difference from {d.reading.standard}. Zero is the same colour.</p><LightCheck lights={d.reading.lights} judged={judged} /><div className="mt-2 space-y-1"><DipFile d={d} /></div></div>}
            {[d.note, d.answerNote].filter(Boolean).map((n, i) => <p key={i} className="text-[12px] text-stone-400">{n}</p>)}
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
              <a className={link} href={`/print/lab-dip/${d.id}`} target="_blank" rel="noopener noreferrer"><Printer size={12} /> Weighing sheet</a>
              {d.photoName ? <a className={link} href={`/api/customer-stock/lab-dips/${d.id}/photo`} target="_blank" rel="noopener noreferrer"><ImageIcon size={12} /> Photo</a>
                : <label className={`${link} cursor-pointer`}><ImageIcon size={12} /> Add a photo<input type="file" accept="image/*,application/pdf" className="sr-only" onChange={e => { const file = e.target.files?.[0]; e.target.value = ""; if (file) onPhoto(d, file); }} /></label>}
              <button type="button" className={link} onClick={() => setReading(d)}><ScanLine size={12} /> {d.reading ? "New reading" : "Colour reading"}</button>
              {live && waiting && !d.sentDate && <button type="button" className="inline-flex items-center gap-1 text-[12px] text-stone-400 hover:text-rose-400" onClick={() => onRemove(d)}><Trash2 size={12} /> Remove</button>}
            </div>
          </li>
        );
      })}
    </ul>
    {reading && <ReadingDrawer dip={reading} judged={judged} onClose={() => setReading(null)} onDone={m => { setReading(null); onChanged(m); }} />}
    </>
  );
}

/** When and on what the lab dip was measured, and the file itself when it is kept. */
function DipFile({ d }: { d: DipRow }) {
  const own = d.reading?.sampleInfo, std = d.reading?.standardInfo, when = [own?.at && formatDateShort(new Date(own.at * 1000)), machineText(own)].filter(Boolean).join(" on ");
  return (
    <>
      {when && <p className="text-[12px] text-stone-400">Measured {when}{otherMachine(std, own) ? `. The standard was measured on another machine, ${machineText(std)}` : ""}.</p>}
      {d.colourFile && <FileDetails kept={{ href: `/api/customer-stock/colour-files?dip=${d.id}`, name: d.colourFile }} />}
    </>
  );
}
