/**
 * A list's "Table settings": which columns show and in what order, how it is
 * sorted, how many rows a page holds, how tall a row is, and whether rows
 * alternate in colour. Pure (no React, no storage) so every rule is testable.
 *
 * A saved value is UNTRUSTED: an earlier version of the screen wrote it, so a
 * column may since have been removed (its id is dropped) or added (appended at
 * its default). Nothing stored can make the screen show a column, a sort key or
 * a page size it does not define.
 */

export type ColumnDef = {
  id: string;
  label: string;
  /** Shown the first time, before anyone customises. */
  defaultOn: boolean;
};

export type ColumnPref = { id: string; visible: boolean };
export type SortDir = "asc" | "desc";
export type SortRule = { by: string; dir: SortDir };
export type RowHeight = "compact" | "cozy" | "comfortable";

export type TableSettings = {
  columns: ColumnPref[];
  sort: SortRule[];
  rowsPerPage: number;
  rowHeight: RowHeight;
  altRows: boolean;
};

export const ROWS_PER_PAGE_OPTIONS = [25, 50, 100, 200] as const;
export const ROW_HEIGHTS: ReadonlyArray<RowHeight> = ["compact", "cozy", "comfortable"];
export const DEFAULT_ROWS_PER_PAGE = 50;
export const MAX_SORT_RULES = 3;

export type SettingsSchema = {
  columns: ReadonlyArray<ColumnDef>;
  /** Column ids that may be sorted on (a subset of the columns). */
  sortable: ReadonlyArray<string>;
  defaultSort: SortRule[];
};

export function defaultSettings(schema: SettingsSchema): TableSettings {
  return {
    columns: schema.columns.map(d => ({ id: d.id, visible: d.defaultOn })),
    sort: schema.defaultSort.slice(),
    rowsPerPage: DEFAULT_ROWS_PER_PAGE,
    rowHeight: "cozy",
    altRows: false,
  };
}

function reconcileColumns(defs: ReadonlyArray<ColumnDef>, stored: unknown): ColumnPref[] {
  const known = new Set(defs.map(d => d.id));
  const seen = new Set<string>();
  const out: ColumnPref[] = [];
  if (Array.isArray(stored)) {
    for (const item of stored) {
      if (!item || typeof item !== "object") continue;
      const { id, visible } = item as { id?: unknown; visible?: unknown };
      if (typeof id !== "string" || typeof visible !== "boolean") continue;
      if (!known.has(id) || seen.has(id)) continue;
      seen.add(id);
      out.push({ id, visible });
    }
  }
  for (const d of defs) if (!seen.has(d.id)) out.push({ id: d.id, visible: d.defaultOn });
  // A table with no columns is a bug, not a preference.
  if (out.length > 0 && !out.some(p => p.visible)) {
    const keep = defs[0]?.id ?? out[0].id;
    return out.map(p => (p.id === keep ? { ...p, visible: true } : p));
  }
  return out;
}

function reconcileSort(schema: SettingsSchema, stored: unknown): SortRule[] {
  const ok = new Set(schema.sortable);
  const seen = new Set<string>();
  const out: SortRule[] = [];
  if (Array.isArray(stored)) {
    for (const item of stored) {
      if (!item || typeof item !== "object") continue;
      const { by, dir } = item as { by?: unknown; dir?: unknown };
      if (typeof by !== "string" || !ok.has(by) || seen.has(by)) continue;
      if (dir !== "asc" && dir !== "desc") continue;
      seen.add(by);
      out.push({ by, dir });
      if (out.length >= MAX_SORT_RULES) break;
    }
  }
  return out.length > 0 ? out : schema.defaultSort.slice();
}

/** Merge whatever was stored with what the screen defines today. */
export function reconcileSettings(schema: SettingsSchema, stored: unknown): TableSettings {
  const base = defaultSettings(schema);
  if (!stored || typeof stored !== "object") return base;
  const s = stored as Record<string, unknown>;
  const rows = s.rowsPerPage;
  return {
    columns: reconcileColumns(schema.columns, s.columns),
    sort: reconcileSort(schema, s.sort),
    rowsPerPage: (ROWS_PER_PAGE_OPTIONS as ReadonlyArray<unknown>).includes(rows) ? (rows as number) : base.rowsPerPage,
    rowHeight: ROW_HEIGHTS.includes(s.rowHeight as RowHeight) ? (s.rowHeight as RowHeight) : base.rowHeight,
    altRows: typeof s.altRows === "boolean" ? s.altRows : base.altRows,
  };
}

/** Show or hide one column. Hiding the last visible one is refused. */
export function setColumnVisible(cols: ColumnPref[], id: string, visible: boolean): ColumnPref[] {
  const target = cols.find(c => c.id === id);
  if (!target || target.visible === visible) return cols;
  if (!visible && cols.filter(c => c.visible).length <= 1) return cols;
  return cols.map(c => (c.id === id ? { ...c, visible } : c));
}

/** Move an item to a new position (drag, or the up/down buttons). Never mutates. */
export function moveItem<T>(items: ReadonlyArray<T>, from: number, to: number): T[] {
  const next = items.slice();
  if (from === to || from < 0 || from >= next.length) return next;
  const target = Math.max(0, Math.min(next.length - 1, to));
  const [moved] = next.splice(from, 1);
  next.splice(target, 0, moved);
  return next;
}

/** The defs to render, in the user's order, hidden ones left out. */
export function visibleColumns<T extends ColumnDef>(defs: ReadonlyArray<T>, cols: ColumnPref[]): T[] {
  const byId = new Map(defs.map(d => [d.id, d]));
  const out: T[] = [];
  for (const c of cols) {
    const d = byId.get(c.id);
    if (d && c.visible) out.push(d);
  }
  return out;
}

/** Add a sort rule on the first sortable column not already used, if any. */
export function addSortRule(schema: SettingsSchema, rules: SortRule[]): SortRule[] {
  if (rules.length >= MAX_SORT_RULES) return rules;
  const used = new Set(rules.map(r => r.by));
  const free = schema.sortable.find(id => !used.has(id));
  return free ? [...rules, { by: free, dir: "asc" }] : rules;
}

/** Change which column a rule sorts on; a column already used elsewhere is refused. */
export function setSortBy(rules: SortRule[], index: number, by: string): SortRule[] {
  if (!rules[index] || rules.some((r, i) => i !== index && r.by === by)) return rules;
  return rules.map((r, i) => (i === index ? { ...r, by } : r));
}

export function setSortDir(rules: SortRule[], index: number, dir: SortDir): SortRule[] {
  if (!rules[index]) return rules;
  return rules.map((r, i) => (i === index ? { ...r, dir } : r));
}

/** Remove a rule. The last one stays: an unsorted list has no stable order. */
export function removeSortRule(rules: SortRule[], index: number): SortRule[] {
  if (rules.length <= 1) return rules;
  return rules.filter((_, i) => i !== index);
}

function isBlank(v: unknown): boolean {
  return v === null || v === undefined || v === "";
}

/** Compare two non-blank cells: numbers by value, everything else as text. */
export function compareCells(a: unknown, b: unknown): number {
  if (typeof a === "number" && typeof b === "number") return a - b;
  return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: "base" });
}

/**
 * Sort rows by every rule in turn. Stable (ties keep their original order),
 * and a blank always sorts last whichever way the rule points.
 */
export function sortRows<T>(
  rows: ReadonlyArray<T>,
  rules: ReadonlyArray<SortRule>,
  valueOf: (row: T, by: string) => unknown,
): T[] {
  const indexed = rows.map((row, i) => ({ row, i }));
  indexed.sort((x, y) => {
    for (const rule of rules) {
      const a = valueOf(x.row, rule.by);
      const b = valueOf(y.row, rule.by);
      if (isBlank(a) !== isBlank(b)) return isBlank(a) ? 1 : -1;
      if (isBlank(a)) continue;
      const c = compareCells(a, b);
      if (c !== 0) return rule.dir === "desc" ? -c : c;
    }
    return x.i - y.i;
  });
  return indexed.map(e => e.row);
}

/** The slice of rows for a 1-based page; the page is clamped into range. */
export function pageOf<T>(rows: ReadonlyArray<T>, page: number, perPage: number): { rows: T[]; page: number; pages: number } {
  const size = perPage > 0 ? perPage : DEFAULT_ROWS_PER_PAGE;
  const pages = Math.max(1, Math.ceil(rows.length / size));
  const at = Math.max(1, Math.min(pages, Math.floor(page) || 1));
  return { rows: rows.slice((at - 1) * size, at * size), page: at, pages };
}

/** True when the settings equal what a first-time viewer would see. */
export function isDefaultSettings(schema: SettingsSchema, s: TableSettings): boolean {
  return JSON.stringify(s) === JSON.stringify(defaultSettings(schema));
}
