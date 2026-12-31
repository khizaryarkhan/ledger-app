/** When a morning message is due, and what it says (pure). The hour is the reader's own, so summer time and other countries come out right. */

import { headline, type Forecast } from "@/lib/dyeing/late";

export const MESSAGE_HOURS = [5, 6, 7, 8, 9, 10] as const;
/** A run that was missed is made up for a few hours; after that the morning is over. */
const GRACE_HOURS = 4;

/** The calendar day and hour somebody's clock shows, and their offset as Date#getTimezoneOffset gives it. Null for a zone that is not one. */
export function clockIn(timeZone: string, now: Date): { day: string; hour: number; tz: number } | null {
  try {
    const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).formatToParts(now).map(x => [x.type, x.value]));
    const wall = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute);
    return { day: `${p.year}-${p.month}-${p.day}`, hour: +p.hour, tz: Math.round((Math.floor(now.getTime() / 60_000) * 60_000 - wall) / 60_000) || 0 };
  } catch { return null; }
}
export const isDue = (s: { hour: number; lastSentOn: string | null }, at: { day: string; hour: number }) => at.hour >= s.hour && at.hour < s.hour + GRACE_HOURS && (!s.lastSentOn || s.lastSentOn < at.day);

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"], MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "Mon 4 Jan": the weekday is what people plan by. */
export function sayDay(day: string): string {
  const [y, m, d] = [+day.slice(0, 4), +day.slice(5, 7), +day.slice(8, 10)];
  return `${DAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]} ${d} ${MONTHS[m - 1]}`;
}

const esc = (v: string) => v.replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const SHOWN = 8;

export function morningMessage(f: { jobs: Forecast[]; noHours: boolean }, org: string, url: string): { subject: string; html: string } | null {
  if (!f.jobs.length) return null;   // nothing with a date: no message, rather than one that says nothing
  const bad = f.jobs.filter(j => j.status === "will" || j.status === "late"), tight = f.jobs.filter(j => j.status === "tight");
  const row = (j: Forecast) => {
    const fix = j.fixes[0];
    return `<div style="border-top:1px solid #e5e7eb;padding:12px 0">
      <div style="font-weight:700">${esc(j.name)} · ${esc(j.shade)}</div><div style="color:#4b5563">${esc(j.customer)}, ${Math.round(j.kg)} kg</div>
      <div style="margin-top:4px">Due ${sayDay(j.due)}. ${j.ready ? `Will be ready <b style="color:#b3261e">${sayDay(j.ready)}</b>${j.daysOver ? `, ${j.daysOver} day${j.daysOver === 1 ? "" : "s"} late` : ""}.` : "<b style=\"color:#b3261e\">No day in sight.</b>"}</div>
      ${j.causes[0] ? `<div><b>Why:</b> ${esc(j.causes[0])}</div>` : ""}${fix ? `<div><b>${fix.saves ? "This saves it:" : "Do now:"}</b> ${esc(fix.text)}</div>` : ""}</div>`;
  };
  return {
    subject: `${headline(f.jobs)} · ${org}`.replace(/[\r\n]+/g, " ").slice(0, 200),
    html: `<div style="font-family:system-ui,-apple-system,'Segoe UI',sans-serif;font-size:15px;line-height:1.5;color:#111827;max-width:560px">
      <p style="font-size:18px;font-weight:700;margin:0 0 8px">${esc(headline(f.jobs))}</p>
      ${f.noHours ? "<p>The machines have no working hours set, so queues are not counted.</p>" : ""}
      ${bad.slice(0, SHOWN).map(row).join("")}${bad.length > SHOWN ? `<p>And ${bad.length - SHOWN} more.</p>` : ""}
      ${tight.length ? `<p style="border-top:1px solid #e5e7eb;padding-top:12px">No day to spare: ${esc(tight.slice(0, SHOWN).map(j => `${j.name} (${sayDay(j.due)})`).join(", "))}${tight.length > SHOWN ? ` and ${tight.length - SHOWN} more` : ""}.</p>` : ""}
      <p style="margin-top:16px"><a href="${esc(url)}" style="display:inline-block;background:#047857;color:#fff;text-decoration:none;font-weight:600;padding:10px 18px;border-radius:6px">Open Dates at Risk</a></p>
      <p style="font-size:12px;color:#6b7280">You asked for this message each morning. Switch it off on the same page.</p></div>`,
  };
}
