"use client";

/** What a colour file says, in words, and whether it looks like the colour it was given for. */

import { useState, type PointerEvent, type ReactNode } from "react";
import { AlertTriangle } from "lucide-react";
import { ShadeDot } from "@/components/shade-name";
import { FileDetails } from "@/components/colour-memory/file-details";
import { formatDateShort } from "@/lib/format";
import { lightLabel } from "@/lib/dyeing/lights";
import { machineCheck, machineText } from "@/lib/dyeing/qtx-file";
import { curvePoints, readingWords, xyzOf, unlikeColour, type SwatchReading, type suggestFrom } from "@/lib/dyeing/colour-reading";

type Read = ReturnType<typeof suggestFrom> & Pick<SwatchReading, "name" | "viewing" | "lab" | "info"> & { r?: number[] };

export function ReadingNote({ read, wanted, text, kept }: {
  read: Read; wanted?: { name: string; colour?: string | null } | null;
  /** The file just chosen, or the one that is kept. */ text?: string; kept?: { href: string; name: string };
}) {
  const info = read.info, check = read.r ? machineCheck(info?.xyz, xyzOf(read.r), read.r) : null;
  const unlike = !!wanted && unlikeColour(wanted.colour, read.colour);
  return (
    <div className="space-y-3">
      {unlike && (
        <p role="alert" className="flex items-start gap-2 rounded-md px-3 py-2 text-[13px] text-amber-400 ring-1 ring-amber-500">
          <AlertTriangle size={15} className="mt-0.5 shrink-0" aria-hidden />
          <span>This looks like the wrong file. {wanted!.name} is {wanted!.colour}, but this file is {read.colour}.</span>
        </p>
      )}
      <dl className="grid grid-cols-2 sm:grid-cols-3 gap-x-4 gap-y-3 text-[13px]">
        <Item label="Name in the file">{read.name}</Item>
        <Item label="It measures as"><span className="inline-flex items-center gap-1.5"><ShadeDot colour={read.colour} depth={read.depth} size={16} />{read.colour}{read.fluorescent ? ", fluorescent" : ""}</span></Item>
        <Item label="How much dye it takes">{read.depth}</Item>
        {readingWords(read.lab).map(x => <Item key={x.label} label={x.label}>{x.text}</Item>)}
        {info?.at && <Item label="Measured on">{formatDateShort(new Date(info.at * 1000))}</Item>}
        {machineText(info) && <Item label="Machine">{machineText(info)}</Item>}
        {read.viewing && <Item label="Machine settings">{read.viewing}</Item>}
        {info?.tolerance && <Item label="Tolerance in the file">{info.tolerance}</Item>}
      </dl>
      {read.r && <Curve r={read.r} />}
      {check && <p className="text-[12px] text-stone-400">{check.light
        ? `Checked: our figures agree with the machine's own, which it worked out for ${lightLabel(check.light).replace(/^./, c => c.toLowerCase())}.`
        : "The machine's own figures are for a light we do not have, so ours could not be checked against them."}</p>}
      {(text !== undefined || kept) && <FileDetails text={text} kept={kept} />}
    </div>
  );
}

/** Where each name belongs on a scale from 400 to 700 nm. */
const MARKS: [string, number][] = [["violet", 7], ["blue", 22], ["green", 42], ["yellow", 58], ["red", 84]];

function Item({ label, children }: { label: string; children: ReactNode }) {
  return <div className="min-w-0"><dt className="text-[12px] text-stone-400">{label}</dt><dd className="text-stone-100 break-words">{children}</dd></div>;
}

/** How much of each colour of light the swatch sends back. A high line over the red end is a red, over the blue end a blue. */
function Curve({ r }: { r: number[] }) {
  const [at, setAt] = useState<number | null>(null);
  const points = curvePoints(r), top = Math.max(100, ...points.map(p => p.pct)), x = (i: number) => (i / (points.length - 1)) * 100, y = (pct: number) => 100 - (pct / top) * 100;
  const move = (e: PointerEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    setAt(Math.min(points.length - 1, Math.max(0, Math.round(((e.clientX - box.left) / box.width) * (points.length - 1)))));
  };
  const seen = at === null ? null : points[at], most = points.reduce((a, b) => (b.pct > a.pct ? b : a));
  return (
    <figure className="max-w-md">
      <figcaption className="mb-1 flex justify-between gap-3 text-[12px] text-stone-400">
        <span>Light the swatch sends back</span>
        <span className="tabular-nums text-stone-200">{seen ? `${seen.hue}: ${Math.round(seen.pct)}%` : `Most in ${most.hue}: ${Math.round(most.pct)}%`}</span>
      </figcaption>
      <div className="relative h-20 touch-pan-y border-b border-stone-700" onPointerMove={move} onPointerLeave={() => setAt(null)}>
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="absolute inset-0 h-full w-full overflow-visible text-stone-100" role="img" aria-label={`Reflectance curve. The swatch sends back most light in ${most.hue}, ${Math.round(most.pct)} percent.`}>
          <polyline points={points.map((p, i) => `${x(i)},${y(p.pct)}`).join(" ")} fill="none" stroke="currentColor" strokeWidth={2} strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
        </svg>
        {seen && <span aria-hidden className="pointer-events-none absolute inset-y-0 w-px bg-stone-500" style={{ left: `${x(at!)}%` }} />}
      </div>
      <div aria-hidden className="h-1.5" style={{ background: "linear-gradient(90deg,#6a2fb0,#2a55d8 17%,#1aa6b8 30%,#2fa84a 42%,#e8d21d 58%,#f08a1d 66%,#d92b22 78%,#8f1712)" }} />
      <div aria-hidden className="relative mt-1 h-4 text-[11px] text-stone-400">{MARKS.map(([name, left]) => <span key={name} className="absolute -translate-x-1/2" style={{ left: `${left}%` }}>{name}</span>)}</div>
    </figure>
  );
}
