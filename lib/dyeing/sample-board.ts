/**
 * How the Samples page is read at a glance (pure, client-safe): the columns of the colour board, the figures on top, what comes first, the one next
 * step of a sample and the groups of the list. Nothing here is stored: a sample moves because the work was done, never because a card was dragged.
 */

import { dueState } from "@/lib/dyeing/job-card";
import { DEPTHS } from "@/lib/dyeing/shades";
import { SAMPLE_STAGE, standing, type SampleStage } from "@/lib/dyeing/samples";

export type BoardSample = {
  id: string; sampleNo: string; partyName: string; colour: string; colourFamily: string | null; depth: string | null; kind: string; status: string; stage: SampleStage; rush: boolean;
  neededBy: string | null; receivedDate: string; grams: number | null; hasFabric: boolean; itemName: string | null; tests: number; askedTests: string[] | null; testsLeft: string[];
  sentOn: string | null; customerSaid: { text: string } | null;
};

/** The columns, in the order the work is done. */
export const BOARD_STAGES: { key: SampleStage; label: string; empty: string }[] = [
  { key: "test", label: "To test", empty: "New samples start here." },
  { key: "formula", label: "Dye a lab dip", empty: "Tested samples with a colour to match." },
  { key: "send", label: "Send the lab dip", empty: "Lab dips that are dyed and not sent yet." },
  { key: "answer", label: "With the customer", empty: "Lab dips the customer is looking at." },
  { key: "report", label: "Send the results", empty: "Testing only, with every test done." },
];
export const onBoard = (s: Pick<BoardSample, "stage">) => BOARD_STAGES.some(b => b.key === s.stage);

const open = (s: Pick<BoardSample, "status">) => s.status === "Open";
export const isDue = (s: Pick<BoardSample, "status" | "neededBy">, today: string) => open(s) && !!s.neededBy && s.neededBy <= today;
const day = (d: string) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)) / 86400000;
export const daysBetween = (from: string, to: string) => day(to) - day(from);

/** "3 days late", "Due today", "Due in 4 days". Null when nobody gave a date, or the sample is over. */
export function dueWords(s: Pick<BoardSample, "status" | "neededBy">, today: string): { text: string; tone: "late" | "soon" | "ok" } | null {
  if (!open(s) || !s.neededBy) return null;
  const n = daysBetween(today, s.neededBy), many = (d: number) => `${d} ${d === 1 ? "day" : "days"}`;
  return { text: n < 0 ? `${many(-n)} late` : n === 0 ? "Due today" : n === 1 ? "Due tomorrow" : `Due in ${many(n)}`, tone: n <= 0 ? "late" : dueState(s.neededBy, today) === "soon" ? "soon" : "ok" };
}

/** The figures on top. Each one is also a filter. */
export type Tile = "due" | "rush" | "lab" | "customer" | "said";
export const TILES: { key: Tile; label: string; hint: string; is: (s: BoardSample, today: string) => boolean }[] = [
  { key: "due", label: "Due today or late", hint: "Needed by today, or already past", is: isDue },
  { key: "rush", label: "Rush", hint: "The customer is in a hurry", is: s => open(s) && s.rush },
  { key: "lab", label: "With the lab", hint: "To test, to dye or to send", is: s => open(s) && ["test", "formula", "send"].includes(s.stage) },
  { key: "customer", label: "With the customer", hint: "Lab dips sent, no answer yet", is: s => open(s) && s.stage === "answer" && !s.customerSaid },
  { key: "said", label: "Customer has answered", hint: "Answered on their own page: record it", is: s => open(s) && !!s.customerSaid },
];

/** What comes first: what is late or due today, then a rush, then the nearest date. Without a date, the oldest first. */
export const firstFirst = (today: string) => (a: BoardSample, b: BoardSample) =>
  Number(isDue(b, today)) - Number(isDue(a, today)) || Number(b.rush) - Number(a.rush) || (a.neededBy ?? "9999").localeCompare(b.neededBy ?? "9999") || a.receivedDate.localeCompare(b.receivedDate);

/** The one step a card offers, whose work it is, and the form it opens. */
export type Step = { label: string; duty: "lab" | "sample_in"; start: "test" | "dip" | "send" | null };
export function nextStep(s: Pick<BoardSample, "stage" | "tests" | "testsLeft">): Step | null {
  if (s.stage === "test") return { label: !s.tests ? "Test the fabric" : s.testsLeft.length ? "Record the other tests" : "Choose the fabric", duty: "lab", start: "test" };
  if (s.stage === "formula") return { label: "Record a lab dip", duty: "lab", start: "dip" };
  if (s.stage === "send") return { label: "Send the lab dip", duty: "lab", start: "send" };
  if (s.stage === "answer") return { label: "Record the answer", duty: "lab", start: null };
  return s.stage === "report" ? { label: "Send the results", duty: "sample_in", start: null } : null;
}

// ── the list ──

export type GroupBy = "none" | "customer" | "stage" | "colour" | "fabric" | "due";
export const GROUPS: { key: GroupBy; label: string }[] = [
  { key: "none", label: "No groups" }, { key: "customer", label: "Customer" }, { key: "stage", label: "Where it stands" }, { key: "due", label: "When it is needed" }, { key: "colour", label: "Basic colour" }, { key: "fabric", label: "Fabric" },
];
const DUE_GROUPS = ["Late", "Due today", "In the next 7 days", "Later", "No date", "Closed or cancelled"];
function dueGroup(s: BoardSample, today: string): string {
  if (!open(s)) return DUE_GROUPS[5];
  if (!s.neededBy) return DUE_GROUPS[4];
  const n = daysBetween(today, s.neededBy);
  return DUE_GROUPS[n < 0 ? 0 : n === 0 ? 1 : n <= 7 ? 2 : 3];
}
const groupOf = (s: BoardSample, by: GroupBy, today: string): string =>
  by === "customer" ? s.partyName : by === "stage" ? SAMPLE_STAGE[s.stage] : by === "due" ? dueGroup(s, today)
    : by === "colour" ? (s.colourFamily ? s.colourFamily[0].toUpperCase() + s.colourFamily.slice(1) : s.kind === "test" ? "Testing only" : "Not set")
      : by === "fabric" ? (s.hasFabric ? s.itemName ?? "Not known yet" : "Only a colour came") : "";

export type Group<T> = { key: string; rows: T[]; grams: number; due: number; rush: number };
/** The rows as they are sorted, put into groups. Stages and dates keep their own order; the rest go by name, what is not known last. */
export function groupSamples<T extends BoardSample>(rows: T[], by: GroupBy, today: string): Group<T>[] {
  if (by === "none") return [{ key: "", ...totals(rows, today), rows }];
  const map = new Map<string, T[]>();
  for (const s of rows) { const k = groupOf(s, by, today); map.set(k, [...(map.get(k) ?? []), s]); }
  const order = by === "stage" ? Object.values(SAMPLE_STAGE) : by === "due" ? DUE_GROUPS : null, last = ["Not set", "Testing only", "Not known yet", "Only a colour came"];
  const keys = [...map.keys()].sort((a, b) => (order ? order.indexOf(a) - order.indexOf(b) : last.indexOf(a) - last.indexOf(b) || a.localeCompare(b)));
  return keys.map(key => ({ key, ...totals(map.get(key)!, today), rows: map.get(key)! }));
}
const totals = (rows: BoardSample[], today: string) => ({
  grams: rows.reduce((n, s) => n + (s.grams ?? 0), 0), due: rows.filter(s => isDue(s, today)).length, rush: rows.filter(s => open(s) && s.rush).length,
});

/** How many of the tests asked for are in. Null when none were asked for. */
export function testProgress(s: Pick<BoardSample, "askedTests" | "testsLeft">): { done: number; of: number } | null {
  const of = s.askedTests?.length ?? 0;
  return of ? { done: of - s.testsLeft.length, of } : null;
}
export const whereItStands = (s: BoardSample) => standing(s);
/** Light before dark, for sorting a colour column. */
export const depthRank = (d: string | null) => { const i = (DEPTHS as readonly string[]).indexOf(d ?? ""); return i < 0 ? 9 : i; };
