/**
 * Job card rules (pure): what a customer asked for on one lot of their goods (shade, wash, promised date).
 *
 * One card per lot. Two shades from one customer lot mean converting it into two internal lots first, so a card never
 * has to split a quantity. Dates are literal YYYY-MM-DD strings.
 */

export type JobCard = { shade: string | null; wash: string | null; promisedDate: string | null; note: string | null };
export type JobCardInput = { shade?: unknown; wash?: unknown; promisedDate?: unknown; note?: unknown };

/** Days before the promised date from which an open job reads as due soon. */
export const DUE_SOON_DAYS = 3;

const MAX = { shade: 80, wash: 80, note: 500 } as const;

const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);

/** A real calendar day, not only the right shape: 2026-02-30 is refused. */
export function isCalendarDay(v: unknown): v is string {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const [y, m, d] = v.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function readJobCard(input: JobCardInput | null | undefined): JobCard {
  return { shade: text(input?.shade), wash: text(input?.wash), promisedDate: text(input?.promisedDate), note: text(input?.note) };
}

export const isBlankCard = (c: JobCard) => !c.shade && !c.wash && !c.promisedDate && !c.note;

/** Why this card cannot be saved, or null. `receivedDate` is when the goods arrived. */
export function jobCardError(c: JobCard, receivedDate?: string | null): string | null {
  if ((c.shade?.length ?? 0) > MAX.shade) return `Keep the colour under ${MAX.shade} characters.`;
  if ((c.wash?.length ?? 0) > MAX.wash) return `Keep the wash under ${MAX.wash} characters.`;
  if ((c.note?.length ?? 0) > MAX.note) return `Keep the note under ${MAX.note} characters.`;
  if (c.promisedDate && !isCalendarDay(c.promisedDate)) return "The Expected Completion Date is not a valid date.";
  if (c.promisedDate && receivedDate && c.promisedDate < receivedDate) return "The Expected Completion Date is before the goods arrived.";
  return null;
}

/**
 * The card of a lot made from several lots: shade, wash and note are kept only when every source says the same,
 * and the promise is the earliest one, so merging can never push a customer's date back.
 */
export function mergeJobCards(cards: (JobCard | null | undefined)[]): JobCard | null {
  const same = (pick: (c: JobCard) => string | null) => {
    const all = cards.map(c => (c ? pick(c) : null));
    return all.every(v => v === all[0]) ? all[0] ?? null : null;
  };
  const dates = cards.map(c => c?.promisedDate).filter((d): d is string => !!d).sort();
  const merged = { shade: same(c => c.shade), wash: same(c => c.wash), note: same(c => c.note), promisedDate: dates[0] ?? null };
  return isBlankCard(merged) ? null : merged;
}

/** What a batch made from several lots has to meet: every shade on it, and the earliest promise. */
export function summariseCards(cards: (JobCard | null | undefined)[]): { shade: string | null; promisedDate: string | null } {
  const shades = [...new Set(cards.map(c => c?.shade).filter((s): s is string => !!s))];
  const dates = cards.map(c => c?.promisedDate).filter((d): d is string => !!d).sort();
  return { shade: shades.join(", ") || null, promisedDate: dates[0] ?? null };
}

export type JobRisk = "late" | "planned-after" | "soon";

/**
 * Why a promise for goods still with us needs someone, or null. `plannedDays` are the days of the live batches
 * on the lot: a batch planned after the promise is a miss that can still be put right.
 */
export function jobRisk(promisedDate: string | null | undefined, today: string, plannedDays: (string | null | undefined)[]): JobRisk | null {
  const state = dueState(promisedDate, today);
  if (state === "none") return null;
  if (state === "late") return "late";
  if (plannedDays.some(d => !!d && d > promisedDate!)) return "planned-after";
  return state === "soon" ? "soon" : null;
}

export type DueState = "none" | "late" | "soon" | "ok";

/** How a promised date stands today. `today` is the viewer's own day. */
export function dueState(promisedDate: string | null | undefined, today: string): DueState {
  if (!promisedDate) return "none";
  if (promisedDate < today) return "late";
  const [y, m, d] = today.split("-").map(Number);
  const horizon = new Date(Date.UTC(y, m - 1, d + DUE_SOON_DAYS)).toISOString().slice(0, 10);
  return promisedDate <= horizon ? "soon" : "ok";
}
