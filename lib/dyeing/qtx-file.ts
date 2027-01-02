/**
 * Everything a QTX file holds besides its curves (pure). There is no published rulebook for the format, so this knows the fields real files
 * carry and shows any other under its own name: nothing in a file is hidden or guessed at.
 */
import { LIGHT_WEIGHTS } from "@/lib/dyeing/light-tables";

export type Xyz = [number, number, number];
/** What is worth seeing of one reading. Null when the file does not say. */
export type FileInfo = { /** Seconds since 1970. */ at: number | null; machine: string | null; serial: string | null; /** The machine's own X, Y, Z. */ xyz: Xyz | null; tolerance: string | null };

/** The text of a file in whichever way it was written. Old instrument software wrote Windows characters, which UTF-8 would spoil. */
export function textOf(bytes: ArrayBuffer): string {
  const b = new Uint8Array(bytes), as = (kind: string, fatal = false) => new TextDecoder(kind, { fatal }).decode(bytes);
  if (b[0] === 0xff && b[1] === 0xfe) return as("utf-16le");
  try { return as("utf-8", true); } catch { return as("windows-1252"); }
}

const line = (v: string | undefined) => (v ?? "").trim().replace(/,$/, "").trim();
const FIRST_DAY = 631152000, LAST_DAY = 4102444800;   // 1990 to 2100: outside it the clock was never set

/** `get` reads a field of the block by its name without STD_ or BAT_. */
export function infoOf(get: (field: string) => string): FileInfo {
  const at = Number(get("DATETIME")), params = get("MEASDLL_PARAMS"), param = (name: string) => new RegExp(`(?:^|,)\\s*${name}\\s*:([^,]*)`, "i").exec(params)?.[1].trim();
  const xyz = ["X", "Y", "Z"].map(k => get(k)).map(v => (v ? Number(v) : NaN));
  const tolerance = [get("TOL_PARAMS"), get("TOL_VALUES")].filter(Boolean).join(" ").slice(0, 200);
  return {
    at: Number.isInteger(at) && at > FIRST_DAY && at < LAST_DAY ? at : null,
    machine: (get("INST_TYPE") || param("Instrument Name") || param("Model") || "").slice(0, 80) || null,
    serial: (get("INSTRUMENT_SERIAL_NO") || param("Serial number") || "").slice(0, 40) || null,
    xyz: xyz.every(v => Number.isFinite(v) && v >= 0) && xyz[1] > 0 ? xyz as Xyz : null,
    tolerance: tolerance || null,
  };
}

/** True only when both files name their machine and the two are not the same one. */
export function otherMachine(a: FileInfo | null | undefined, b: FileInfo | null | undefined): boolean {
  if (!a || !b) return false;
  const same = (x: string, y: string) => x.toLowerCase().replace(/\s/g, "") === y.toLowerCase().replace(/\s/g, "");
  if (a.serial && b.serial) return !same(a.serial, b.serial);
  return !!a.machine && !!b.machine && !same(a.machine, b.machine);
}
export const machineText = (i: FileInfo | null | undefined) => (i ? [i.machine, i.serial && `no. ${i.serial}`].filter(Boolean).join(", ") : "");

/**
 * The machine's own X, Y, Z against ours. A file does not say which light they were worked out for, so the light that fits is looked for.
 * Null when there is nothing to compare, and light null when none of ours fits: another light or observer, which proves nothing wrong.
 */
export const FITS_WITHIN = 0.5;
export function machineCheck(own: Xyz | null | undefined, daylight: number[], r: number[]): { light: "D65" | "TL84" | "CWF" | "A" | null; off: number } | null {
  if (!own) return null;
  const of = (w: readonly (readonly number[])[]) => w.map(row => row.reduce((s, v, i) => s + v * r[i] / 100, 0));
  const tries = [["D65", daylight], ...(["TL84", "CWF", "A"] as const).map(k => [k, of(LIGHT_WEIGHTS[k])])] as ["D65" | "TL84" | "CWF" | "A", number[]][];
  const best = tries.map(([light, xyz]) => ({ light, off: Math.max(...xyz.map((v, i) => Math.abs(v - own[i]))) })).reduce((a, b) => (b.off < a.off ? b : a));
  return best.off <= FITS_WITHIN ? { light: best.light, off: Math.round(best.off * 100) / 100 } : { light: null, off: Math.round(best.off * 100) / 100 };
}

const KNOWN: Record<string, string> = {
  NAME: "Name", DATETIME: "Measured on", VIEWING: "Settings", REFLPOINTS: "Points in the curve", REFLINTERVAL: "Step of the curve (nm)", REFLLOW: "Curve starts at (nm)", R: "Curve (% of light sent back)",
  X: "Machine's own X", Y: "Machine's own Y", Z: "Machine's own Z", INST_TYPE: "Machine", INSTRUMENT_SERIAL_NO: "Machine serial number", MEASDLL_PARAMS: "Machine details",
  TOL_PARAMS: "Tolerance, kind", TOL_VALUES: "Tolerance, figures", CONTRAST_RATIO: "Contrast ratio", FRM_FILE_NAME: "Taken from file",
};
export type FileSection = { title: string; rows: { label: string; value: string }[] };
/** Every field of every section that says something, in the file's own order. */
export function fileSections(text: string): FileSection[] {
  const out: FileSection[] = [];
  for (const raw of text.replace(/^\uFEFF/, "").split(/\r?\n/)) {
    const head = /^\s*\[(.+)\]\s*$/.exec(raw);
    if (head) { out.push({ title: /^STANDARD_DATA/i.test(head[1]) ? "Standard" : /^BATCH_DATA/i.test(head[1]) ? "Sample" : head[1].trim(), rows: [] }); continue; }
    const at = raw.indexOf("=");
    if (at < 1) continue;
    const key = raw.slice(0, at).trim(), value = line(raw.slice(at + 1)), part = /^(STD|BAT)_(.+)$/i.exec(key);
    if (!value) continue;
    if (!out.length) out.push({ title: "File", rows: [] });
    const section = out[out.length - 1];
    // A sample names the standard it belongs to: that is not its own name.
    const label = part ? (section.title === "Sample" && part[1].toUpperCase() === "STD" && part[2].toUpperCase() === "NAME" ? "Belongs to standard" : KNOWN[part[2].toUpperCase()]) : undefined;
    section.rows.push({ label: label ?? key, value });
  }
  return out.filter(s => s.rows.length);
}
