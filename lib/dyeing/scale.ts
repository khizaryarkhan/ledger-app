/**
 * What a weighing scale sends (pure). Most scales print one line of text per reading, such as "ST,GS,+  12.345kg" (A&D, CAS),
 * "S S     100.00 g" (Mettler Toledo) or plain "  12.345 kg". The unit is read, never assumed: a line without one is not used.
 */

import { convert } from "@/lib/inventory/uom";

export type ScaleReading = { value: number; unit: string; /** null = this scale does not say. */ stable: boolean | null };

const UNITS: Record<string, string> = { kg: "kg", g: "g", lb: "lb", lbs: "lb", oz: "oz" };

export function readScaleLine(line: string): ScaleReading | null {
  const text = line.replace(/[^\x20-\x7e]/g, " ").trim();
  if (!text || /^(OL|S\s*[+-]|S\s+I)\b|\bOL\b|over\s*load|err/i.test(text)) return null;   // overload, or the scale could not weigh
  const m = /([+-]?)\s*(\d+(?:\.\d+)?|\.\d+)\s*(kg|g|lbs?|oz)\b/i.exec(text);
  if (!m) return null;
  const before = text.slice(0, m.index).toUpperCase();
  const stable = /\bST\b|^S\s+S\b/.test(before) ? true : /\bUS\b|\bSD\b|^S\s+D\b/.test(before) ? false : null;
  return { value: Number(m[2]) * (m[1] === "-" ? -1 : 1), unit: UNITS[m[3].toLowerCase()], stable };
}

/** Lines out of a stream that arrives in pieces; the unfinished end is kept for the next piece. */
export function takeLines(buffer: string, piece: string): { lines: string[]; rest: string } {
  const parts = (buffer + piece).split(/[\r\n]+/), rest = parts.pop() ?? "";
  return { lines: parts.filter(p => p.trim()), rest: rest.slice(-200) };
}

const SAME = 3;
/** Settled: the scale says so, or, when it does not say, its last readings are the same. */
export function settled(last: ScaleReading[]): ScaleReading | null {
  const now = last[last.length - 1];
  if (!now || now.stable === false) return null;
  if (now.stable) return now;
  const tail = last.slice(-SAME);
  return tail.length === SAME && tail.every(r => r.value === now.value && r.unit === now.unit) ? now : null;
}

/** The weight in the ingredient's own unit, or why it cannot be taken. */
export function weightFor(r: ScaleReading | null, uom: string | null): { qty: number } | { why: string } {
  if (!r) return { why: "Wait until the scale is still." };
  if (!(r.value > 0)) return { why: "The scale shows nothing on it." };
  const got = convert(r.value, r.unit, uom ?? "");
  return got.ok === true ? { qty: Math.round(got.qty * 1e6) / 1e6 } : { why: `This is kept in ${uom || "no unit"}, which a scale cannot give.` };
}
