/**
 * From records to a report (pure). Everything a person reads as a figure is worked out here: grouped, added up, divided, compared, sorted.
 * Quantities in different units are never added: each unit has its own rows and its own total.
 */

import { MAX_ROWS, datasetOf, describeReport, isMoney, isTimeDim, type DatasetId, type Kind, type ReportRequest, type View } from "@/lib/pax/dyeing/catalog";

/** One source record: what it is, where to open it, and its raw numbers. A number not on record is null, never 0. */
export type Fact = { ref: string; href: string | null; day: string | null; uom: string; dims: Record<string, string | null>; n: Record<string, number | null>; extra?: Record<string, string | null>; /** Part or all of its cost is not on record. */ uncosted?: boolean };

export type Column = { key: string; label: string; kind: Kind | "text" | "date" };
export type Row = { cells: (string | number | null)[]; href?: string | null; /** The filters that list the records behind this row. */ drill?: Record<string, string[]>; flag?: "small" | "large" };
export type Report = {
  dataset: DatasetId; agent: string; title: string; request: ReportRequest;
  from: string | null; to: string | null; previous: { from: string; to: string } | null;
  filters: { label: string; values: string[] }[];
  columns: Column[]; rows: Row[]; totals: Row[]; moreRows: number; groups: number; records: number;
  view: View; notes: string[]; currency: string | null; refreshedAt: string;
};

const NONE = "Not recorded";
const DAY = 86_400_000;
const at = (d: string) => Date.parse(`${d}T00:00:00Z`);
export const addDays = (d: string, k: number) => new Date(at(d) + k * DAY).toISOString().slice(0, 10);
/** The first day of the week (Monday) or month a day is in. */
export function bucket(day: string, by: string): string {
  if (by === "month") return day.slice(0, 7);
  if (by === "week") return addDays(day, -((new Date(at(day)).getUTCDay() + 6) % 7));
  return day;
}
const round = (v: number, dp: number) => { const p = 10 ** dp; return Math.round((v + Math.sign(v) * Number.EPSILON) * p) / p; };
const DP: Record<Kind, number> = { int: 0, qty: 6, hours: 2, percent: 2, money: 4, rate: 2 };
const text = (f: Fact, dim: string) => (isTimeDim(dim) ? (f.day ? bucket(f.day, dim) : NONE) : f.dims[dim] || NONE);

/** Default period when nobody named one: this month so far. Said on the report, so it is never a hidden assumption. */
export function periodOf(r: ReportRequest, today: string): { from: string; to: string; assumed: boolean } {
  const to = r.to ?? (r.from && r.from > today ? r.from : today);
  return { from: r.from ?? `${to.slice(0, 7)}-01`, to, assumed: !r.from && !r.to };
}
export function previousOf(from: string, to: string) {
  // A whole month is compared with the whole month before it, not with the same number of days.
  const whole = from.endsWith("-01") && addDays(to, 1).endsWith("-01");
  if (whole) { const end = addDays(from, -1), months = (Number(to.slice(0, 4)) - Number(from.slice(0, 4))) * 12 + Number(to.slice(5, 7)) - Number(from.slice(5, 7)) + 1; const s = new Date(at(from)); s.setUTCMonth(s.getUTCMonth() - months); return { from: s.toISOString().slice(0, 10), to: end }; }
  const len = Math.round((at(to) - at(from)) / DAY) + 1;
  return { from: addDays(from, -len), to: addDays(from, -1) };
}

type Sums = Record<string, { v: number; seen: boolean }>;
function addUp(facts: Fact[]): Sums {
  const s: Sums = {};
  for (const f of facts) for (const [k, v] of Object.entries(f.n)) { const x = (s[k] ??= { v: 0, seen: false }); if (v != null) { x.v += v; x.seen = true; } }
  return s;
}
export function valueOf(dataset: DatasetId, m: string, s: Sums): number | null {
  const d = datasetOf(dataset).measures[m];
  if (d.sum) return s[d.sum]?.seen ? round(s[d.sum].v, d.dp ?? DP[d.kind]) : d.kind === "int" ? 0 : null;
  const [top, bottom] = d.ratio!, b = s[bottom]?.v ?? 0;
  if (!s[top]?.seen || Math.abs(b) < 1e-9) return null;
  return round((s[top].v / b) * (d.kind === "percent" ? 100 : 1), DP[d.kind]);
}

/** Names are matched on part of the name; for a filter named in `exact`, on the whole of it. */
export function filterFacts(facts: Fact[], r: ReportRequest): { facts: Fact[]; notes: string[] } {
  const d = datasetOf(r.dataset), notes: string[] = [];
  let left = facts;
  for (const [dim, values] of Object.entries(r.filters ?? {})) {
    const want = values.map(v => v.trim().toLowerCase()), whole = !!r.exact?.includes(dim), has = (have: string, w: string) => (whole ? have === w : have.includes(w));
    const names = new Set(left.map(f => text(f, dim)));
    values.forEach((v, i) => {
      if ([...names].some(x => has(x.toLowerCase(), want[i]))) return;
      const near = [...new Set(facts.map(f => text(f, dim)))].filter(x => x !== NONE).sort().slice(0, 8);
      notes.push(`Nothing matches ${d.dims[dim].toLowerCase()} "${v}"${near.length ? `. There is: ${near.join(", ")}` : ""}.`);
    });
    left = left.filter(f => want.some(w => has(text(f, dim).toLowerCase(), w)));
    const matched = [...new Set(left.map(f => text(f, dim)))];
    if (!whole && !isTimeDim(dim) && matched.length > values.length) notes.push(`"${values.join(", ")}" matches ${matched.length}: ${matched.sort().slice(0, 8).join(", ")}${matched.length > 8 ? " and more" : ""}.`);
  }
  return { facts: left, notes };
}

export type BuildInput = {
  request: ReportRequest; facts: Fact[]; before?: Fact[]; from: string | null; to: string | null; previous?: { from: string; to: string } | null;
  canSeeCost: boolean; currency: string | null; notes?: string[]; refreshedAt: string;
};

export function buildReport(i: BuildInput): Report {
  const r = i.request, d = datasetOf(r.dataset), notes = [...(i.notes ?? [])];
  const got = filterFacts(i.facts, r), facts = got.facts;
  notes.push(...got.notes);
  let measures = r.measures ?? d.defaults;
  if (!i.canSeeCost && measures.some(m => isMoney(r.dataset, m))) {
    measures = measures.filter(m => !isMoney(r.dataset, m));
    if (!measures.length) measures = d.defaults.filter(m => !isMoney(r.dataset, m));
    notes.push("Costs are left out: your access does not include money.");
  }
  // Said only over what this report counts: a cost with holes in it must say so, and one without must not.
  const holes = measures.some(m => isMoney(r.dataset, m)) ? facts.filter(f => f.uncosted).length : 0;
  if (holes) notes.push(`${holes} batch${holes === 1 ? " here has" : "es here have"} no full cost on record, so the cost is lower than it really was.`);
  const dims = r.groupBy ?? [], units = [...new Set(facts.map(f => f.uom))].sort(), mixed = units.length > 1;
  const lone = measures.some(m => d.measures[m].single);
  const value = (m: string, s: Sums, records = 1) => (d.measures[m].single && records > 1 ? null : valueOf(r.dataset, m, s));
  // Compared on the first measure only: a table with every figure three times over is not readable.
  const versus = r.compare && i.previous ? measures[0] : null;
  const listing = !dims.length && r.view !== "kpi" && !versus;
  // "100 %" beside a single batch says nothing, so a list leaves out shares of a count.
  if (listing) { const kept = measures.filter(m => !(d.measures[m].kind === "percent" && Object.values(d.measures).some(x => x.kind === "int" && x.sum === d.measures[m].ratio![0]))); if (kept.length) measures = kept; }

  const unit = (m: string) => { const k = d.measures[m].kind; return k === "qty" && !mixed && units[0] ? ` (${units[0]})` : k === "money" && i.currency ? ` (${i.currency})` : ""; };
  const mCols: Column[] = measures.map(m => ({ key: m, label: `${d.measures[m].label}${unit(m)}`, kind: d.measures[m].kind }));
  const vCols: Column[] = versus ? [{ key: "before", label: `${d.measures[versus].label} before`, kind: d.measures[versus].kind }, { key: "change", label: "Change", kind: d.measures[versus].kind }, { key: "change_pct", label: "Change %", kind: "percent" }] : [];
  const change = (now: number | null, was: number | null) => [was, now == null || was == null ? null : round(now - was, 6), now == null || !was ? null : round(((now - was) / Math.abs(was)) * 100, 2)];
  const flagOf = (s: Sums): Row["flag"] => {
    if (r.dataset !== "consumption") return undefined;
    const v = s.variance?.v ?? 0, std = s.standard?.v ?? 0;
    return Math.abs(v) < 1e-6 ? undefined : std > 0 && Math.abs(v / std) <= 0.1 ? "small" : "large";
  };
  // Nothing on hand is itself the answer, so a zero is only left out where it means "not one of these".
  const says = (vals: (number | null)[]) => vals.some(v => v) || (d.time !== "period" && measures.includes(d.defaults[0]));
  const before = i.before ? filterFacts(i.before, r).facts : [];

  let columns: Column[], rows: Row[];
  if (listing) {
    const shown = Object.keys(d.dims).filter(k => !isTimeDim(k) && k !== "batch" && k !== "item").filter(k => facts.some(f => f.dims[k])).slice(0, 5);
    const item = "item" in d.dims;
    columns = [{ key: "ref", label: "Record", kind: "text" }, ...(d.time === "period" ? [{ key: "day", label: "Day", kind: "date" as const }] : []), ...(item ? [{ key: "item", label: d.dims.item, kind: "text" as const }] : []),
      ...shown.map(k => ({ key: k, label: d.dims[k], kind: "text" as const })), ...(d.record ?? []), ...(mixed ? [{ key: "uom", label: "Unit", kind: "text" as const }] : []), ...mCols];
    // Records that have none of what was asked (a first-time batch in a list of re-dyes) are not in the list.
    rows = facts.filter(f => { const s = addUp([f]); return says(measures.map(m => value(m, s))); }).map(f => { const s = addUp([f]); return {
      cells: [f.ref, ...(d.time === "period" ? [f.day] : []), ...(item ? [f.dims.item] : []), ...shown.map(k => f.dims[k] ?? null), ...(d.record ?? []).map(x => f.extra?.[x.key] ?? null), ...(mixed ? [f.uom] : []), ...measures.map(m => value(m, s))],
      href: f.href, flag: flagOf(s),
    }; });
  } else {
    const key = (f: Fact) => JSON.stringify([...dims.map(x => text(f, x)), f.uom]);
    const by = new Map<string, Fact[]>(), was = new Map<string, Fact[]>();
    for (const f of facts) { const k = key(f); by.get(k)?.push(f) ?? by.set(k, [f]); }
    if (versus) for (const f of before) { const k = key(f); was.get(k)?.push(f) ?? was.set(k, [f]); if (!by.has(k)) by.set(k, []); }
    if (!dims.length && !by.size) by.set(JSON.stringify([""]), []);
    // A trend shows the quiet days too: a gap closed up would read as steady work.
    if (dims.length === 1 && isTimeDim(dims[0]) && i.from && i.to && facts.length) for (const u of units) for (let x = i.from; x <= i.to; x = addDays(x, 1)) { const k = JSON.stringify([bucket(x, dims[0]), u]); if (!by.has(k)) by.set(k, []); }
    columns = [...dims.map(k => ({ key: k, label: d.dims[k], kind: "text" as const })), ...(mixed && dims.length ? [{ key: "uom", label: "Unit", kind: "text" as const }] : []), ...mCols, ...vCols];
    rows = [...by].flatMap(([k, fs]) => {
      const parts = JSON.parse(k) as string[], names = parts.slice(0, dims.length), u = parts[parts.length - 1], s = addUp(fs), vals = measures.map(m => value(m, s, fs.length));
      // A group with nothing to show for what was asked (a shade with no re-dyes) is not a row.
      if (dims.length && !isTimeDim(dims[0]) && !says(vals) && !(versus && value(versus, addUp(was.get(k) ?? [])))) return [];
      return [{ cells: [...names, ...(mixed && dims.length ? [u] : []), ...vals, ...(versus ? change(vals[0], value(versus, addUp(was.get(k) ?? []))) : [])], drill: names.length ? Object.fromEntries(dims.map((x, j) => [x, [names[j]]])) : undefined, flag: flagOf(s) }];
    });
  }

  // Sorting: by what was asked; else time forwards, dates soonest first, and otherwise the biggest first.
  const col = r.sort ? columns.findIndex(c => c.key === r.sort!.by) : dims.some(isTimeDim) ? dims.findIndex(isTimeDim) : listing && d.record?.some(x => x.key === "due") ? columns.findIndex(c => c.key === "due") : listing && d.time === "period" ? 1 : columns.findIndex(c => c.key === measures[0]);
  const dir = r.sort ? (r.sort.dir === "asc" ? 1 : -1) : col >= 0 && (columns[col].kind === "text" || columns[col].kind === "date") ? 1 : -1;
  if (col >= 0) rows.sort((a, b) => {
    const x = a.cells[col], y = b.cells[col];
    if (x == null || y == null) return x == null ? (y == null ? 0 : 1) : -1;
    return dir * (typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y))) || String(a.cells[0]).localeCompare(String(b.cells[0]));
  });
  // Along time it is the oldest that go, never the newest.
  const overTime = col >= 0 && isTimeDim(columns[col].key) && dir === 1 && !listing, limit = r.limit ?? (listing ? 50 : overTime ? MAX_ROWS : MAX_SHOWN), all = rows.length;
  rows = overTime ? rows.slice(-limit) : rows.slice(0, limit);

  const lead = columns.length - mCols.length - vCols.length;
  const totals: Row[] = !lead || !facts.length || lone ? [] : units.map(u => {
    const mine = facts.filter(f => f.uom === u), s = addUp(mine), vals = measures.map(m => value(m, s, mine.length));
    const label = Array.from({ length: lead }, (_, j) => (j === 0 ? "Total" : mixed && columns[j].key === "uom" ? u : null));
    return { cells: [...label, ...vals, ...(versus ? change(vals[0], value(versus, addUp(before.filter(f => f.uom === u)))) : [])], flag: flagOf(s) };
  });
  if (all > rows.length) notes.push(`${all - rows.length} ${overTime ? "older" : "more"} ${all - rows.length === 1 ? "row is" : "rows are"} not shown. The total includes ${all - rows.length === 1 ? "it" : "them"}.`);
  if (lone && !listing && facts.length) notes.push("Amounts of different dyes and chemicals are never added up. A dash means there is more than one: list them instead.");
  if (facts.length && !rows.length) notes.push("There is something on record, but none of these figures is above zero.");
  if (!facts.length && !got.notes.length) notes.push("There is nothing on record for this.");

  const view: View = r.view === "kpi" ? "kpi" : listing || !rows.length ? "table" : r.view ?? (isTimeDim(dims[0] ?? "") ? "line" : dims.length ? "bar" : "kpi");
  return {
    dataset: r.dataset, agent: d.agent, title: describeReport(r), request: { ...r, measures, ...(d.time === "period" ? { from: i.from!, to: i.to! } : {}) },
    from: i.from, to: i.to, previous: versus ? i.previous! : null,
    filters: Object.entries(r.filters ?? {}).map(([k, values]) => ({ label: d.dims[k], values })),
    columns, rows, totals, moreRows: all - rows.length, groups: all, records: listing ? all : facts.length, view, notes: [...new Set(notes)],
    currency: measures.some(m => isMoney(r.dataset, m)) ? i.currency : null, refreshedAt: i.refreshedAt,
  };
}
const MAX_SHOWN = 30;

/**
 * Who leads and who trails on each figure, said by code over every row: a model asked to "point out what stands out" will otherwise call the
 * second-largest the largest. Left out where units differ or there is nothing to compare.
 */
function leaders(r: Report): string[] {
  const splits = (r.request.groupBy ?? []).length, names = splits || (r.rows.length ? 1 : 0);
  if (r.rows.length < 2 || r.moreRows || r.columns.some(c => c.key === "uom")) return [];
  return r.columns.flatMap((c, i) => {
    if (c.kind === "text" || c.kind === "date") return [];
    const have = r.rows.filter(x => typeof x.cells[i] === "number"), v = have.map(x => x.cells[i] as number), hi = Math.max(...v), lo = Math.min(...v);
    if (have.length < 2 || hi === lo) return [];
    const who = (n: number) => have.filter(x => x.cells[i] === n).map(x => x.cells.slice(0, names).join(", ")).slice(0, 4).join(" and ");
    return [`${c.label}: highest ${who(hi)} (${hi}), lowest ${who(lo)} (${lo})`];
  });
}

/** What the model is given: the finished figures, to talk about and never to work out. */
export function reportText(r: Report, maxRows = 30): string {
  const cell = (v: string | number | null) => (v == null ? "not recorded" : String(v));
  const line = (x: Row) => x.cells.map(cell).join(" | ") + (x.flag ? ` [${x.flag} variance]` : "");
  return [
    `REPORT "${r.title}"${r.from ? `, ${r.from} to ${r.to}` : ", as it stands now"}${r.previous ? `, compared with ${r.previous.from} to ${r.previous.to}` : ""}. ${r.groups} row(s) from ${r.records} source record(s).`,
    r.columns.map(c => c.label).join(" | "), ...r.rows.slice(0, maxRows).map(line), ...r.totals.map(line),
    ...leaders(r).map(x => `COMPARED ${x}.`),
    ...(r.rows.length > maxRows ? [`(${r.rows.length - maxRows} more rows are on the user's screen)`] : []), ...r.notes.map(x => `NOTE: ${x}`),
  ].join("\n");
}
