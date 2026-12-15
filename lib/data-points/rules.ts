/**
 * Data points mapping: the pure rules. No database, no network.
 *
 * A "data point" (Rep, Region) is something a company records in its books in
 * its own way: a QuickBooks Class, a Location, or a sales-form custom field.
 * We capture the raw source values on each invoice once (`SourceTags`), then
 * resolve them against the admin's mapping as often as needed, so changing a
 * mapping never needs another trip to QuickBooks.
 *
 * Resolution is two steps:
 *   1. invoice -> one source value (line rule decides when lines disagree)
 *   2. value -> a Rep/Region id (the admin's saved match, else an exact name)
 * and the result is ROLLED UP to the project (else customer) that owns the
 * invoice, because that is where rep scoping reads it (lib/rep-scope.ts).
 */

export type DataPointKey = "rep" | "region";
export const DATA_POINT_KEYS: readonly DataPointKey[] = ["rep", "region"];

export type SourceKind = "qbo_class" | "qbo_location" | "qbo_custom_field";
export const SOURCE_KINDS: readonly SourceKind[] = ["qbo_class", "qbo_location", "qbo_custom_field"];

export type LineRule = "largest" | "first" | "flag";
export const LINE_RULES: readonly LineRule[] = ["largest", "first", "flag"];

/** fill_blanks: only set a rep/region that is empty. overwrite: the books win. */
export type ApplyMode = "fill_blanks" | "overwrite";
export const APPLY_MODES: readonly ApplyMode[] = ["fill_blanks", "overwrite"];

/** Beyond this many distinct values a field is free text, not a list. */
export const MAX_LIST_VALUES = 40;

/** Raw values read off one QuickBooks invoice. `null` on the row = never captured. */
export interface SourceTags {
  /** One entry per invoice line that carries a class. */
  class?: { v: string; amt: number }[];
  location?: string | null;
  /** Custom field definition id -> value. Blank values are left out. */
  cf?: Record<string, string>;
}

export interface SourceRef {
  kind: SourceKind;
  /** Custom field definition id. Unused for class and location. */
  ref?: string | null;
}

export interface Target { id: string; name: string }

function clean(s: unknown): string {
  return typeof s === "string" ? s.trim() : "";
}

/** Read the source values off a QuickBooks invoice. Always returns an object, so
 *  "captured, nothing recorded" (`{}`) differs from "never captured" (null). */
export function extractQboTags(qi: any, classNames?: ReadonlyMap<string, string>): SourceTags {
  const tags: SourceTags = {};
  const lines: { v: string; amt: number }[] = [];
  // QuickBooks sometimes returns a class as an id with no name, so fall back to the company's class list.
  const nameOf = (ref: any): string => clean(ref?.name) || clean(classNames?.get(String(ref?.value ?? "")));
  const walk = (list: any[]) => {
    for (const l of list || []) {
      // The class can sit on any kind of line, not only a plain item line.
      const ref = l?.SalesItemLineDetail?.ClassRef ?? l?.DiscountLineDetail?.ClassRef ?? l?.GroupLineDetail?.ClassRef;
      const name = nameOf(ref);
      if (name) lines.push({ v: name, amt: Math.abs(parseFloat(l?.Amount) || 0) });
      if (l?.GroupLineDetail?.Line) walk(l.GroupLineDetail.Line);
    }
  };
  walk(qi?.Line);
  // A class recorded once at the top of the transaction, when no line carries one.
  if (!lines.length) {
    const head = nameOf(qi?.ClassRef);
    if (head) lines.push({ v: head, amt: Math.abs(parseFloat(qi?.TotalAmt) || 0) });
  }
  if (lines.length) tags.class = lines;
  const loc = clean(qi?.DepartmentRef?.name);
  if (loc) tags.location = loc;
  const cf: Record<string, string> = {};
  for (const f of qi?.CustomField || []) {
    const id = clean(String(f?.DefinitionId ?? ""));
    const val = clean(f?.StringValue);
    if (id && val) cf[id] = val;
  }
  if (Object.keys(cf).length) tags.cf = cf;
  return tags;
}

/** Lower-case letters and digits only, so "O. Siddiqui" and "o siddiqui" compare equal. */
export function normName(s: string): string {
  return clean(s).toLowerCase().replace(/[^a-z0-9]/g, "");
}

/** "Omar Siddiqui" -> "os". */
function initialsOf(name: string): string {
  return clean(name).toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).map((w) => w[0]).join("");
}

export interface Match {
  id: string | null;
  how: "exact" | "suggested" | "none";
  /** Every plausible target, so a screen can offer them when there is no single answer. */
  candidates: string[];
}

/**
 * Find the Ledger rep/region a source value refers to.
 * exact: same name ignoring case, spacing and punctuation, and unique.
 * suggested: exactly one target starts the same way ("SAR" and "SARA") or has those initials.
 * Anything with two or more candidates is NOT guessed.
 */
export function suggestMatch(value: string, targets: Target[]): Match {
  const key = normName(value);
  if (!key) return { id: null, how: "none", candidates: [] };
  const exact = targets.filter((t) => normName(t.name) === key);
  if (exact.length === 1) return { id: exact[0].id, how: "exact", candidates: [exact[0].id] };
  if (exact.length > 1) return { id: null, how: "none", candidates: exact.map((t) => t.id) };
  const close = targets.filter((t) => {
    const n = normName(t.name);
    if (!n) return false;
    if (key.length >= 2 && (n.startsWith(key) || (n.length >= 2 && key.startsWith(n)))) return true;
    return key.length >= 2 && key === initialsOf(t.name);
  });
  if (close.length === 1) return { id: close[0].id, how: "suggested", candidates: [close[0].id] };
  return { id: null, how: "none", candidates: close.map((t) => t.id) };
}

export interface InvoiceValue {
  value: string | null;
  /** True when the lines disagree and the rule is "flag": nothing is used. */
  mixed: boolean;
}

/** One source value for one invoice. */
export function invoiceSourceValue(tags: SourceTags | null | undefined, src: SourceRef, rule: LineRule): InvoiceValue {
  if (!tags) return { value: null, mixed: false };
  if (src.kind === "qbo_location") return { value: clean(tags.location) || null, mixed: false };
  if (src.kind === "qbo_custom_field") {
    const v = src.ref ? clean(tags.cf?.[src.ref]) : "";
    return { value: v || null, mixed: false };
  }
  const lines = tags.class || [];
  if (!lines.length) return { value: null, mixed: false };
  const totals = new Map<string, number>();
  for (const l of lines) totals.set(l.v, (totals.get(l.v) || 0) + l.amt);
  if (totals.size === 1) return { value: lines[0].v, mixed: false };
  if (rule === "flag") return { value: null, mixed: true };
  if (rule === "first") return { value: lines[0].v, mixed: false };
  let best = lines[0].v;
  let bestAmt = -1;
  for (const [v, amt] of totals) {
    if (amt > bestAmt) { best = v; bestAmt = amt; }
  }
  return { value: best, mixed: false };
}

export type Resolution =
  | { status: "mapped"; id: string }
  | { status: "skipped" }
  | { status: "unmapped" };

/**
 * A saved admin match wins; else an exact name match; else unmapped.
 * Only EXACT names are applied without being saved. A mere suggestion is never
 * applied on its own: a wrong rep match would show one rep's customers to another.
 */
export function resolveValue(
  value: string,
  saved: Map<string, { targetId: string | null; skipped: boolean }>,
  targets: Target[],
): Resolution {
  const s = saved.get(normName(value));
  if (s) {
    if (s.skipped) return { status: "skipped" };
    if (s.targetId && targets.some((t) => t.id === s.targetId)) return { status: "mapped", id: s.targetId };
    return { status: "unmapped" };
  }
  const m = suggestMatch(value, targets);
  if (m.how === "exact" && m.id) return { status: "mapped", id: m.id };
  return { status: "unmapped" };
}

export interface EntityInvoice {
  /** "p:<projectId>" when the invoice has a project, else "c:<customerId>". */
  entity: string;
  /** The resolved rep/region id, or null when there is none to use. */
  target: string | null;
  mixed: boolean;
  /** YYYY-MM-DD, compared as a string. Never parsed into a Date. */
  date: string;
}

export interface EntityResult {
  entity: string;
  winner: string | null;
  /** More than one distinct target, or a line-level disagreement. For the admin to see. */
  conflicted: boolean;
}

/** Most common target per entity; the newest invoice breaks a tie. */
export function rollUp(rows: EntityInvoice[]): EntityResult[] {
  const byEntity = new Map<string, EntityInvoice[]>();
  for (const r of rows) {
    const list = byEntity.get(r.entity);
    if (list) list.push(r); else byEntity.set(r.entity, [r]);
  }
  const out: EntityResult[] = [];
  for (const [entity, list] of byEntity) {
    const counts = new Map<string, { n: number; latest: string }>();
    let anyMixed = false;
    for (const r of list) {
      if (r.mixed) anyMixed = true;
      if (!r.target) continue;
      const c = counts.get(r.target);
      if (c) { c.n += 1; if (r.date > c.latest) c.latest = r.date; }
      else counts.set(r.target, { n: 1, latest: r.date });
    }
    let winner: string | null = null;
    let best: { n: number; latest: string } | null = null;
    for (const [id, c] of counts) {
      // Most invoices, then the newest, then the lower id, so the answer never depends on query order.
      const wins = !best || c.n > best.n
        || (c.n === best.n && c.latest > best.latest)
        || (c.n === best.n && c.latest === best.latest && winner !== null && id < winner);
      if (wins) { winner = id; best = c; }
    }
    out.push({ entity, winner, conflicted: anyMixed || counts.size > 1 });
  }
  return out;
}

/** Whether to write `winner` over `current`. */
export function shouldWrite(current: string | null, winner: string | null, mode: ApplyMode): boolean {
  if (!winner) return false;
  if (mode === "fill_blanks") return !current;
  return current !== winner;
}

export interface FieldValueCount { value: string; count: number }

export interface DiscoveredField {
  /** Stable key: "qbo_class", "qbo_location" or "qbo_custom_field:<id>". */
  key: string;
  kind: SourceKind;
  ref: string | null;
  label: string;
  level: "line" | "invoice";
  /** Invoices in the sample that have any value here. */
  invoices: number;
  distinct: number;
  values: FieldValueCount[];
}

export function fieldKey(kind: SourceKind, ref?: string | null): string {
  return kind === "qbo_custom_field" ? `${kind}:${ref ?? ""}` : kind;
}

export function parseFieldKey(key: string): SourceRef | null {
  if (key === "qbo_class" || key === "qbo_location") return { kind: key, ref: null };
  if (key.startsWith("qbo_custom_field:")) {
    const ref = key.slice("qbo_custom_field:".length);
    return ref ? { kind: "qbo_custom_field", ref } : null;
  }
  return null;
}

/** A field is mappable when it reads as a short list rather than free text. */
export function isListLike(f: Pick<DiscoveredField, "distinct">): boolean {
  return f.distinct > 0 && f.distinct <= MAX_LIST_VALUES;
}

/**
 * Which discovered field best matches a target list, as a share of invoices whose value
 * resolves to a target (exact or suggested). Used to pre-pick a source for companies that
 * already have their reps and regions typed in. Below `min` we do not guess.
 */
export function suggestField(fields: DiscoveredField[], targets: Target[], min = 0.5): string | null {
  if (!targets.length) return null;
  let bestKey: string | null = null;
  let bestScore = 0;
  for (const f of fields) {
    if (!isListLike(f)) continue;
    let hit = 0;
    let total = 0;
    for (const v of f.values) {
      total += v.count;
      if (suggestMatch(v.value, targets).id) hit += v.count;
    }
    const score = total ? hit / total : 0;
    if (score > bestScore) { bestScore = score; bestKey = f.key; }
  }
  return bestScore >= min ? bestKey : null;
}
