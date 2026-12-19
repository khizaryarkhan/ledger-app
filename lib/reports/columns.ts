/**
 * Column choice for a report, shared by every report that has a Customise panel (Journal, General Ledger,
 * Trial Balance). PURE and client-safe: it only moves column KEYS around; each report owns its own registry of
 * what a key means. A stored or typed list is untrusted, so it is always re-checked against the report's keys.
 */

export type ColumnKind = "text" | "date" | "money" | "qty";

export interface ColumnDef {
  key: string;
  label: string;
  /** Heading the column is listed under in the "More columns" list. */
  group: string;
  kind: ColumnKind;
}

/** Known keys only, each once, in the order given. Empty or unreadable falls back to the defaults. */
export function sanitizeColumnKeys(stored: unknown, valid: ReadonlySet<string>, defaults: readonly string[]): string[] {
  if (!Array.isArray(stored)) return [...defaults];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const k of stored) {
    if (typeof k !== "string" || !valid.has(k) || seen.has(k)) continue;
    seen.add(k);
    out.push(k);
  }
  return out.length ? out : [...defaults];
}

export function addColumnKey(cols: readonly string[], key: string, valid: ReadonlySet<string>): string[] {
  return valid.has(key) && !cols.includes(key) ? [...cols, key] : [...cols];
}

/** The last column cannot be removed: a report with no columns says nothing. */
export function removeColumnKey(cols: readonly string[], key: string): string[] {
  return cols.length <= 1 ? [...cols] : cols.filter((k) => k !== key);
}

export function moveColumnKey(cols: readonly string[], key: string, by: -1 | 1): string[] {
  const i = cols.indexOf(key);
  const j = i + by;
  if (i < 0 || j < 0 || j >= cols.length) return [...cols];
  const next = [...cols];
  [next[i], next[j]] = [next[j], next[i]];
  return next;
}

/** Index of the first non-money column: where a "Total for …" label goes so it never covers a figure. */
export function labelColumnIndex(defs: readonly { kind: string }[]): number {
  return Math.max(0, defs.findIndex((d) => d.kind !== "money"));
}
