"use client";

/** The whole colour file, for whoever wants it: every field it holds, and the file itself to keep or send on. Closed until asked for. */

import { useState } from "react";
import { ChevronDown, ChevronRight, Download } from "lucide-react";
import { fileSections, type FileSection } from "@/lib/dyeing/qtx-file";

type Props = { /** A file just chosen, not saved yet. */ text?: string; /** One that is kept: where to fetch it, and its name. */ kept?: { href: string; name: string } };
const SHOWN = 12;   // a file can hold hundreds of readings

export function FileDetails({ text, kept }: Props) {
  const [open, setOpen] = useState(false), [got, setGot] = useState<string | null>(null), [err, setErr] = useState("");
  async function toggle() {
    setOpen(o => !o);
    if (open || !kept || got !== null) return;
    setErr("");
    const res = await fetch(kept.href).catch(() => null);
    if (!res?.ok) return setErr("Could not open the file.");
    setGot(await res.text());
  }
  const body = text ?? got, sections = open && body !== null && body !== undefined ? fileSections(body) : [], Arrow = open ? ChevronDown : ChevronRight;
  return (
    <div className="text-[12px]">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <button type="button" aria-expanded={open} onClick={toggle} className="inline-flex items-center gap-1 text-sky-400 hover:underline"><Arrow size={13} aria-hidden /> Everything in this file</button>
        {kept && <a href={kept.href} className="inline-flex min-w-0 items-center gap-1 text-sky-400 hover:underline"><Download size={12} aria-hidden /> <span className="break-all">Download {kept.name}</span></a>}
      </div>
      {open && (err ? <p role="alert" className="mt-2 text-rose-400">{err}</p> : body === null || body === undefined ? <p className="mt-2 text-stone-400">Opening…</p> : (
        <div className="mt-2 max-h-72 space-y-3 overflow-y-auto rounded-md border border-stone-800 p-3">
          {sections.slice(0, SHOWN).map((s, i) => <Section key={i} s={s} />)}
          {sections.length > SHOWN && <p className="text-stone-400">And {sections.length - SHOWN} more readings. Download the file to see them all.</p>}
          {!sections.length && <p className="text-stone-400">The file holds no fields.</p>}
        </div>
      ))}
    </div>
  );
}

function Section({ s }: { s: FileSection }) {
  return (
    <div>
      <p className="font-semibold text-stone-100">{s.title}</p>
      <dl className="mt-1 grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-x-3 gap-y-1">
        {s.rows.map((r, i) => <div key={i} className="contents"><dt className="break-words text-stone-400">{r.label}</dt><dd className="text-stone-200 [overflow-wrap:anywhere]">{value(r)}</dd></div>)}
      </dl>
    </div>
  );
}
/** The file writes the day as seconds since 1970. Shown in the viewer's own time. */
function value(r: { label: string; value: string }) {
  const at = Number(r.value);
  return r.label === "Measured on" && at > 0 ? new Date(at * 1000).toLocaleString() : r.value;
}
