"use client";

/** Choose a spectrophotometer file and the one reading in it that is the colour wanted. */

import { useMemo, useState } from "react";
import { Field, SelectField, t } from "@/components/form-kit";
import { textOf } from "@/lib/dyeing/qtx-file";
import { QTX_MAX, likelySwatch, readQtx, swatchOf, type SwatchReading } from "@/lib/dyeing/colour-reading";

export type SwatchPick = { text: string; at: number; swatch: SwatchReading; fileName: string };

export function SwatchFile({ onPick, hint }: { onPick: (p: SwatchPick | null) => void; hint: string }) {
  const [text, setText] = useState("");
  const [at, setAt] = useState(-1);
  const [fileName, setFileName] = useState("");
  const [err, setErr] = useState("");
  const { readings, skipped } = useMemo(() => readQtx(text), [text]);

  function choose(all: string, i: number, name = fileName) {
    const swatch = swatchOf(readQtx(all).readings, i);
    setAt(i); onPick(swatch ? { text: all, at: i, swatch, fileName: name } : null);
  }
  async function open(file: File | undefined) {
    setErr(""); setText(""); setAt(-1); onPick(null);
    if (!file) return;
    if (file.size > QTX_MAX) return setErr("This file is too big. Export only the reading you need.");
    const all = textOf(await file.arrayBuffer()), got = readQtx(all).readings;
    if (!got.length) return setErr("There is no colour reading in this file. Export it as QTX from the instrument's software.");
    setText(all); setFileName(file.name); choose(all, likelySwatch(got), file.name);
  }
  return (
    <div className="space-y-3">
      <Field label="Colour reading (QTX file)" hint={hint} error={err || undefined}>
        <input type="file" accept=".qtx,.txt,text/plain" className="text-[12px] text-stone-400" onChange={e => void open(e.target.files?.[0])} />
      </Field>
      {readings.length > 1 && (
        <Field label="Which reading is the colour wanted?" required>
          <SelectField inset value={String(at)} onChange={e => choose(text, Number(e.target.value))}>{readings.map((r, i) => <option key={i} value={i}>{r.name}{r.kind === "standard" ? " (standard)" : ""}</option>)}</SelectField>
        </Field>
      )}
      {skipped.length > 0 && <p className={t.secondary}>Not used: {skipped.slice(0, 3).join("; ")}.</p>}
    </div>
  );
}
