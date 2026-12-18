// Saved reports: pure rules. No database, no framework.
//
// A saved report is a RECIPE, never figures: the one `analyze` lookup definition (ANALYZE_BODY, the same
// strict schema the live tool uses) plus how its dates behave on refresh. A stored value is untrusted
// when it is read back, so it is parsed again with the live schema on every run; anything that no longer
// fits is refused whole and never partly run.

import { z } from "zod";
import { ANALYZE_BODY, type AnalyzeBody } from "@/lib/pax/analyze-schema";

export const MAX_REPORTS_PER_USER = 50;
export const MAX_TITLE = 80;
const DAY_MS = 86_400_000;

const DEFINITION = z.object({
  v: z.literal(1),
  body: ANALYZE_BODY,
  dates: z.enum(["fixed", "rolling"]),
}).strict();

export type SavedDefinition = z.infer<typeof DEFINITION>;

const SAVE_INPUT = z.object({ title: z.string(), definition: DEFINITION }).strict();

type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;

/** What a person sends to save a report. Strict: an unknown key anywhere is an error. */
export function parseSaveInput(raw: unknown): Parsed<{ title: string; definition: SavedDefinition }> {
  if (!raw || typeof raw !== "object" || typeof (raw as { title?: unknown }).title !== "string") return { ok: false, error: "Give the report a name." };
  const title = (raw as { title: string }).title.trim();
  if (!title) return { ok: false, error: "Give the report a name." };
  if (title.length > MAX_TITLE) return { ok: false, error: `The name can be at most ${MAX_TITLE} characters.` };
  if (CONTROL.test(title)) return { ok: false, error: "The name cannot contain control characters." };
  const parsed = SAVE_INPUT.safeParse({ ...(raw as object), title });
  if (parsed.success === false) return { ok: false, error: parsed.error.issues[0]?.message ?? "That report cannot be saved." };
  return { ok: true, value: { title, definition: parsed.data.definition } };
}

/** A definition read back from storage: untrusted, checked against the live schema every time. */
export function parseStoredDefinition(raw: unknown): Parsed<SavedDefinition> {
  const parsed = DEFINITION.safeParse(raw);
  if (parsed.success === false) return { ok: false, error: "This report no longer matches what the app can run." };
  return { ok: true, value: parsed.data };
}

const parts = (ymd: string): [number, number, number] => {
  const [y, m, d] = ymd.split("-").map(Number);
  return [y, m, d];
};
const toMs = (ymd: string): number => { const [y, m, d] = parts(ymd); return Date.UTC(y, m - 1, d); };
const fromMs = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

/** The body to run today. Fixed: as saved. Rolling: as at today, or the same-length window ending today. */
export function resolveBody(def: SavedDefinition, today: string): AnalyzeBody {
  const b = def.body;
  if (def.dates === "fixed" || b.dataset === "bank") return { ...b };
  if (b.dataset === "payments") {
    const { asOf: _a, from, to, ...rest } = b;
    const len = from && to ? Math.max(0, Math.round((toMs(to) - toMs(from)) / DAY_MS)) : 0;
    return { ...rest, from: fromMs(toMs(today) - len * DAY_MS), to: today };
  }
  const { from: _f, to: _t, ...rest } = b;
  return { ...rest, asOf: today };
}

/** The viewer's own date is believed only within a day of the server's (every timezone). */
export function plausibleToday(day: string, nowMs: number = Date.now()): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const [y, m, d] = parts(day);
  const t = new Date(Date.UTC(y, m - 1, d));
  if (t.getUTCFullYear() !== y || t.getUTCMonth() !== m - 1 || t.getUTCDate() !== d) return false;
  const serverDay = Math.floor(nowMs / DAY_MS) * DAY_MS;
  return Math.abs(t.getTime() - serverDay) <= DAY_MS;
}

/** What to offer when saving: dates typed into the lookup are kept; no dates means always up to date. */
export function suggestDates(body: AnalyzeBody): "fixed" | "rolling" {
  return body.asOf || body.from || body.to ? "fixed" : "rolling";
}


const DATASET_LABEL: Record<AnalyzeBody["dataset"], string> = {
  receivables: "Receivables", payments: "Payments received", payables: "Supplier bills", bank: "Bank and card balances",
};

/** A lookup in words. Never field names and never the text of a filter. */
export function describeDefinition(def: SavedDefinition): string {
  const b = def.body;
  let out = DATASET_LABEL[b.dataset];
  if (b.dataset !== "bank" && b.groupBy) out += ` by ${b.groupBy.replace(/_/g, " ")}`;
  if (b.across || b.bands) out += ", by age band";
  if (b.filters?.overdueOnly) out += ", overdue only";
  return out;
}

export interface SaveableReport { definition: SavedDefinition; about: string }
export interface LookupRecord { name: string; ok: boolean; args: unknown }

/** Lookups that only explain the app or the user; they are not data in the answer. */
const NOT_DATA = new Set(["whoami", "list_api_routes", "bible"]);

/**
 * The Save offer for one answer. Offered ONLY when the data in the answer came from exactly one successful
 * `analyze` lookup, so what is saved is exactly what the person saw. Two lookups, or one mixed with another
 * way of reading data, mean the model composed the answer, and a saved recipe would be something else.
 */
export function pickSaveable(lookups: readonly LookupRecord[]): SaveableReport[] {
  const data = lookups.filter((l) => l.ok && !NOT_DATA.has(l.name));
  if (data.length !== 1 || data[0].name !== "analyze") return [];
  const def = parseStoredDefinition({ v: 1, body: data[0].args, dates: "rolling" });
  if (def.ok === false) return [];
  const value: SavedDefinition = { ...def.value, dates: suggestDates(def.value.body) };
  return [{ definition: value, about: describeDefinition(value) }];
}
