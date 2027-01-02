/**
 * Standard chemical sets (pure, client-safe). Salt, soda and other chemicals follow the dye type and how much dye there is in total, not the
 * colour, so they are written down once: chemicals down the side, total dye across the top. A lab dip is then filled in from the set.
 * No figures are supplied: they come from the dye supplier's data sheet or the dye master.
 */
import { PROCESSES } from "@/lib/dyeing/receiving";
import { cleanText } from "@/lib/dyeing/material-spec";

export type SetLine = { itemId: string; /** g or ml per litre of water, or % of the fabric. */ unit: string; /** One per band; null = not used in that band. */ amounts: (number | null)[] };
export type SetInput = { name: string; process: string | null; ratio: number | null; /** Upper ends of the bands, rising. The last band is everything above. */ limits: number[]; lines: SetLine[] };
export type ChemicalSet = SetInput & { id: string };

export const SET_UNITS = [{ key: "g", label: "g per litre" }, { key: "ml", label: "ml per litre" }, { key: "%", label: "% of fabric" }] as const;
export const MAX_LIMITS = 5;
const MAX_LINES = 20;
/** A band's own end belongs to it: a total of exactly 1% is "up to 1%". */
export const bandOf = (limits: readonly number[], total: number): number => { const i = limits.findIndex(l => total <= l); return i < 0 ? limits.length : i; };
export const bandLabel = (limits: readonly number[], i: number): string => (!limits.length ? "Any amount" : i < limits.length ? `Up to ${limits[i]}%` : `Over ${limits[limits.length - 1]}%`);

/** What goes into the water for this much dye, as lines of a lab dip. Nothing until a dye has an amount. */
export function linesFor(set: Pick<SetInput, "limits" | "lines">, total: number): { itemId: string; basis: "pct_weight" | "per_litre"; amount: number; unit: string | null }[] {
  if (!(total > 0)) return [];
  const band = bandOf(set.limits, total);
  return set.lines.flatMap(l => { const amount = l.amounts[band]; return amount ? [{ itemId: l.itemId, basis: l.unit === "%" ? "pct_weight" as const : "per_litre" as const, amount, unit: l.unit === "%" ? null : l.unit }] : []; });
}

/** The set a lab dip starts with: only when one dye method is asked for and exactly one set is for it. Anything else is for the lab to choose. */
export function setFor<T extends Pick<SetInput, "process">>(sets: readonly T[], processes: readonly string[] | null | undefined): T | null {
  if (processes?.length !== 1) return null;
  const hits = sets.filter(s => s.process === processes[0]);
  return hits.length === 1 ? hits[0] : null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const blank = (v: unknown) => v === null || v === undefined || String(v).trim() === "";

/** Used by the form and the server. `nameOf` lets the form name the chemical that is wrong. */
export function readSet(raw: Record<string, any> | null | undefined, nameOf: (id: string) => string | undefined = () => undefined): { set: SetInput } | { error: string } {
  const name = cleanText(raw?.name, 60);
  if (!name) return { error: "Give the set a name, such as Reactive on cotton." };
  const process = blank(raw?.process) ? null : String(raw!.process);
  if (process && !(PROCESSES as readonly string[]).includes(process)) return { error: "Choose the dye method from the list." };
  const ratio = blank(raw?.ratio) ? null : Number(raw!.ratio);
  if (ratio !== null && !(ratio > 0 && ratio <= 1000)) return { error: "The water must be above 0 and up to 1,000." };
  const limits = (Array.isArray(raw?.limits) ? raw!.limits : []).map((x: unknown) => (blank(x) ? NaN : Number(x)));
  if (limits.length > MAX_LIMITS) return { error: "That is too many columns." };
  if (limits.some((x: number) => !(x > 0 && x <= 100))) return { error: "Give each column its % of dye, or remove the column." };
  if (limits.some((x: number, i: number) => i > 0 && x <= limits[i - 1])) return { error: "The % of dye must rise from left to right." };
  const rows: any[] = (Array.isArray(raw?.lines) ? raw!.lines : []).filter((l: any) => l?.itemId || (Array.isArray(l?.amounts) && l.amounts.some((a: unknown) => !blank(a))));
  if (!rows.length) return { error: "Add at least one chemical." };
  if (rows.length > MAX_LINES) return { error: "That is too many chemicals." };
  const lines: SetLine[] = [], seen = new Set<string>();
  for (const l of rows) {
    if (!UUID.test(String(l?.itemId ?? ""))) return { error: "Choose the chemical on each line." };
    const who = nameOf(l.itemId) ?? "One chemical", key = String(l.itemId).toLowerCase();
    if (seen.has(key)) return { error: `${who} is on the list twice.` };
    seen.add(key);
    if (!SET_UNITS.some(u => u.key === l.unit)) return { error: `${who}: choose how the amount is given.` };
    const amounts = Array.from({ length: limits.length + 1 }, (_, i) => (blank(l.amounts?.[i]) ? null : Number(l.amounts[i])));
    if (amounts.some(a => a !== null && !(a >= 0 && a <= (l.unit === "%" ? 100 : 1000)))) return { error: `${who}: one amount does not look right.` };
    if (!amounts.some(a => a)) return { error: `${who}: type how much.` };
    lines.push({ itemId: key, unit: l.unit, amounts: amounts.map(a => a || null) });
  }
  return { set: { name, process, ratio, limits, lines } };
}
