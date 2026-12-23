/**
 * On-time delivery per dye lot (pure). On time = the lot's final delivery date is on or before its Expected Completion
 * Date. A late lot whose lab dip was still with the customer on that date is shown apart and left out of the score.
 * Dates are literal YYYY-MM-DD strings.
 */

export type OnTimeStatus = "on_time" | "late" | "overdue" | "open" | "held" | "no_date";

export const ON_TIME_LABELS: Record<OnTimeStatus, string> = {
  on_time: "On time", late: "Late", overdue: "Overdue", open: "Not yet due", held: "Held for lab dip", no_date: "No date set",
};

export type OnTimeFacts = { expectedDate: string | null; finalDate: string | null; labDip: string | null; labDipApprovedOn: string | null };

export function onTimeStatus(f: OnTimeFacts, today: string): OnTimeStatus {
  const due = f.expectedDate;
  if (!due) return "no_date";
  if (f.finalDate && f.finalDate <= due) return "on_time";
  const missed = !!f.finalDate || today > due;
  if (f.labDip === "pending") return missed ? "held" : "open";
  if (missed && !!f.labDipApprovedOn && f.labDipApprovedOn > due) return "held";
  if (f.finalDate) return "late";
  return missed ? "overdue" : "open";
}

export function daysLate(expectedDate: string | null, on: string): number {
  if (!expectedDate || on <= expectedDate) return 0;
  const ms = (d: string) => Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10)));
  return Math.round((ms(on) - ms(expectedDate)) / 86_400_000);
}

export type OnTimeScore = Record<OnTimeStatus, number> & { judged: number; pct: number | null };

/** The score counts only lots whose outcome is known and is ours: on time, late and overdue. */
export function score(statuses: OnTimeStatus[]): OnTimeScore {
  const n = (s: OnTimeStatus) => statuses.filter(x => x === s).length;
  const counts = { on_time: n("on_time"), late: n("late"), overdue: n("overdue"), open: n("open"), held: n("held"), no_date: n("no_date") };
  const judged = counts.on_time + counts.late + counts.overdue;
  return { ...counts, judged, pct: judged ? Math.round((counts.on_time / judged) * 1000) / 10 : null };
}
