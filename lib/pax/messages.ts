/**
 * Reports sent by email and alerts (pure, client-safe): when one is due where the person is, what counts as news, and what the email says.
 * No model has a part in either: the figures are the report engine's, and every word here is ours.
 */

import { z } from "zod";
import { fmt } from "@/lib/format";
import { clockIn, sayDay } from "@/lib/dyeing/morning";
import type { DatasetId } from "@/lib/pax/dyeing/catalog";
import type { Report } from "@/lib/pax/dyeing/engine";
import { esc, formatCell } from "@/lib/reports/export-html";
import type { ColumnKind, ReportExportModel } from "@/lib/reports/export-model";

/** Said wherever someone asks for a message they can never be sent, such as platform staff looking in from outside. */
export const ONLY_MEMBERS = "Emails and alerts are only for people who belong to this organisation and may change things in it. An admin can add you as a user here.";
export const SEND_HOURS = [5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20] as const;
export const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"] as const;
/** A run that was missed is made up for a few hours; after that the moment is over. */
const GRACE_HOURS = 4;

// ── when ──

const WHEN = { days: z.array(z.number().int().min(1).max(7)).min(1).max(7).optional(), monthDay: z.number().int().min(1).max(28).optional(), hour: z.number().int().refine(h => (SEND_HOURS as readonly number[]).includes(h), "Choose an hour from 5:00 to 20:00.") };
const ZONE = z.string().min(1).max(64).refine(v => !!clockIn(v, new Date()), "Your time zone was not understood.");
const oneOf = (w: { days?: unknown; monthDay?: unknown }) => !!w.days !== !!w.monthDay;
export const SEND_WHEN = z.object({ ...WHEN, timeZone: ZONE }).strict().refine(oneOf, "Choose days of the week, or one day of the month.");
export type SendWhen = z.infer<typeof SEND_WHEN>;
export type When = { days?: number[] | null; monthDay?: number | null; hour: number };

/** 1 = Monday. */
export const weekday = (day: string) => ((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7) + 1;
export const isSendDay = (w: When, day: string) => (w.monthDay ? Number(day.slice(8, 10)) === w.monthDay : !!w.days?.includes(weekday(day)));
export const isSendTime = (w: When & { lastSentOn: string | null }, at: { day: string; hour: number }) => isSendDay(w, at.day) && at.hour >= w.hour && at.hour < w.hour + GRACE_HOURS && (!w.lastSentOn || w.lastSentOn < at.day);
/** The next day it goes out, today included while it still can. `lastSentOn` is the day that was last dealt with, so it is never shown as a day it was sent. */
export function nextSend(w: When & { lastSentOn: string | null }, at: { day: string; hour: number }): string | null {
  for (let i = 0; i < 62; i++) {
    const day = new Date(Date.parse(`${at.day}T00:00:00Z`) + i * 86_400_000).toISOString().slice(0, 10);
    if (isSendDay(w, day) && (i > 0 || ((!w.lastSentOn || w.lastSentOn < day) && at.hour < w.hour + GRACE_HOURS))) return day;
  }
  return null;
}
export function sayWhen(w: When): string {
  const at = `at ${w.hour}:00`, days = [...new Set(w.days ?? [])].sort();
  if (w.monthDay) return `On day ${w.monthDay} of every month ${at}`;
  if (days.length === 7) return `Every day ${at}`;
  const names = days.map(d => WEEKDAYS[d - 1]);
  return `Every ${names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}` : names[0]} ${at}`;
}

// ── alerts ──

export const ALERT_KINDS = ["late_job", "rft_below", "over_standard", "runs_out"] as const;
export type AlertKind = (typeof ALERT_KINDS)[number];
export type AlertInfo = { label: string; what: string; /** Whoever may not see this may not be told about it. */ dataset: DatasetId; limit?: { label: string; start: number; min: number; max: number } };
export const ALERTS: Record<AlertKind, AlertInfo> = {
  late_job: { label: "A job will miss its date", what: "As soon as the plan shows a job will be late, with the reason and what would save it.", dataset: "at_risk" },
  rft_below: { label: "Right first time falls too low", what: "For the month so far, once at least 5 batches can be judged.", dataset: "rft", limit: { label: "Below %", start: 90, min: 1, max: 100 } },
  over_standard: { label: "Too much of a dye or chemical is used", what: "For the month so far, each item used more than its formulas say.", dataset: "consumption", limit: { label: "Over standard by more than %", start: 10, min: 0, max: 500 } },
  runs_out: { label: "A dye or chemical will run out", what: "When the planned batches need more of it than there is in stock.", dataset: "plan" },
};
export const ALERT_INPUT = z.object({ kind: z.enum(ALERT_KINDS), threshold: z.number().optional(), timeZone: ZONE }).strict().superRefine((a, ctx) => {
  const l = ALERTS[a.kind].limit;
  if (l && a.threshold != null && !(a.threshold >= l.min && a.threshold <= l.max)) ctx.addIssue({ code: z.ZodIssueCode.custom, message: `Give a figure from ${l.min} to ${l.max}.` });
});

/** Alerts come between these hours, where the person is; what happens at night is told in the morning. */
export const ALERT_FROM = 6, ALERT_TO = 21;
const AGAIN_MS = 24 * 3_600_000, FORGET_MS = 7 * 24 * 3_600_000;
export type Told = Record<string, { at: number; on: boolean }>;
export type Problem = { key: string; text: string; detail?: string | null; href: string };

/**
 * What is news. A problem is told when it starts and not again while it lasts. One that goes away and comes back is the same problem until it
 * has been gone for a whole day. `next` is what the person knows afterwards: `at` is when it was told or, once it is off, when it went.
 */
export function whatIsNew(told: Told, now: readonly Problem[], at: number): { news: Problem[]; next: Told } {
  const here = new Set(now.map(p => p.key)), next: Told = {};
  for (const [k, v] of Object.entries(told)) {
    if (here.has(k)) next[k] = v.on ? v : { at, on: true };
    else if (v.on) next[k] = { at, on: false };
    else if (at - v.at < FORGET_MS) next[k] = v;
  }
  const news = now.filter(p => { const v = told[p.key]; return !v || (!v.on && at - v.at >= AGAIN_MS); });
  for (const p of news) next[p.key] = { at, on: true };
  return { news, next };
}

const MIN_JUDGED = 5;
const at = (r: Report, key: string) => r.columns.findIndex(c => c.key === key);
export function lateProblems(jobs: readonly { key: string; name: string; customer: string | null; status: string; due: string; ready: string | null; causes: string[]; fixes: { text: string; saves: boolean }[]; href: string }[]): Problem[] {
  return jobs.filter(j => j.status === "will" || j.status === "late").map(j => ({
    key: j.key, href: "/supply-chain/late", text: `${j.name}${j.customer ? ` for ${j.customer}` : ""}, due ${sayDay(j.due)}: ${j.ready ? `ready ${sayDay(j.ready)}` : "no day in sight"}`,
    detail: [j.causes[0], j.fixes[0] ? `${j.fixes[0].saves ? "This saves it: " : ""}${j.fixes[0].text}` : ""].filter(Boolean).join(" ") || null,
  }));
}
export function rftProblems(r: Report, below: number, month: string): Problem[] {
  const x = r.rows[0]?.cells, judged = Number(x?.[at(r, "judged")] ?? 0), pct = x?.[at(r, "rft_pct")];
  return typeof pct === "number" && judged >= MIN_JUDGED && pct < below ? [{ key: `rft:${month}`, text: `Right first time is ${fmt.qty(pct)} % this month, below ${fmt.qty(below)} %`, detail: `${x![at(r, "right")]} of ${judged} batches were right first time.`, href: "/supply-chain/load-reports" }] : [];
}
export function overProblems(r: Report, over: number, month: string): Problem[] {
  const [i, u, p, s, a] = ["item", "uom", "variance_pct", "standard", "actual"].map(k => at(r, k)), unit = (c: Report["rows"][number]["cells"]) => (u >= 0 ? String(c[u] ?? "") : r.columns[s].label.match(/\(([^)]+)\)$/)?.[1] ?? "");
  return r.rows.filter(x => typeof x.cells[p] === "number" && (x.cells[p] as number) > over).map(({ cells: c }) => ({
    key: `over:${month}:${c[i]}:${unit(c)}`, text: `${c[i]} is ${fmt.qty(c[p] as number)} % over standard this month`, detail: `Used ${fmt.qty(c[a] as number)} ${unit(c)}, the formulas say ${fmt.qty(c[s] as number)} ${unit(c)}.`, href: "/pax-console",
  }));
}
/** The first planned batch each item is short for. */
export function outProblems(batches: readonly { no: string; day: string; short: string[] }[]): Problem[] {
  const first = new Map<string, { no: string; day: string }>();
  for (const b of [...batches].sort((x, y) => x.day.localeCompare(y.day) || x.no.localeCompare(y.no))) for (const s of b.short) if (!first.has(s)) first.set(s, b);
  return [...first].map(([item, b]) => ({ key: `out:${item}`, text: `${item} runs out on ${sayDay(b.day)}`, detail: `Batch ${b.no} and later need more than there is in stock. Check what is on order.`, href: "/supply-chain/reorder" }));
}

// ── what the emails say ──

const MAX_ROWS = 40;
const cut = (s: string) => s.replace(/[\r\n]+/g, " ").slice(0, 200);
const page = (body: string, button: { href: string; label: string }, foot: string) => `<div style="font-family:system-ui,-apple-system,'Segoe UI',sans-serif;font-size:15px;line-height:1.5;color:#111827;max-width:760px">${body}
  <p style="margin-top:16px"><a href="${esc(button.href)}" style="display:inline-block;background:#0a2a5e;color:#fff;text-decoration:none;font-weight:600;padding:10px 18px;border-radius:6px">${esc(button.label)}</a></p>
  <p style="font-size:12px;color:#6b7280">${esc(foot)}</p></div>`;

/** A saved report as an email: the same table as on the screen, with its period, filters and notes. */
export function reportEmail(m: ReportExportModel, title: string, org: string, when: When, app: string): { subject: string; html: string } {
  const right = (k: ColumnKind) => (k === "text" || k === "date" ? "" : "text-align:right;white-space:nowrap;"), th = "padding:6px 10px;border-bottom:2px solid #d1d5db;font-size:12px;color:#4b5563;", td = "padding:6px 10px;border-bottom:1px solid #e5e7eb;font-size:13px;";
  const tables = m.sections.map(s => {
    const lines = s.rows.filter(r => r.kind === "line"), left = lines.length - MAX_ROWS, rows = [...lines.slice(0, MAX_ROWS), ...s.rows.filter(r => r.kind !== "line")];
    return `${s.heading ? `<p style="font-weight:600;margin:16px 0 4px">${esc(s.heading)}</p>` : ""}<div style="overflow-x:auto"><table style="border-collapse:collapse;margin-top:8px"><tr>${s.columns.map(c => `<th style="${th}text-align:left;${right(c.kind)}">${esc(c.label)}</th>`).join("")}</tr>${rows.map(r => `<tr>${s.columns.map((c, i) => `<td style="${td}${right(c.kind)}${r.kind === "line" ? "" : "font-weight:600;"}">${formatCell(c.kind, r.cells?.[i] ?? null) || (c.kind === "text" ? "" : "–")}</td>`).join("")}</tr>`).join("")}</table></div>${left > 0 ? `<p style="font-size:12px;color:#6b7280">${left} more rows are in the app.${s.rows.length > lines.length ? " The total includes them." : ""}</p>` : ""}${lines.length ? "" : `<p>There is nothing on record for this.</p>`}`;
  }).join("");
  return {
    subject: cut(`${title} · ${org}`),
    html: page(`<p style="font-size:18px;font-weight:700;margin:0">${esc(title)}</p><p style="font-size:13px;color:#4b5563;margin:2px 0 0">${esc([m.periodLine, ...(m.params ?? []).filter(p => p.label !== "Source records").map(p => `${p.label}: ${p.value}`)].filter(Boolean).join(" · "))}</p>${tables}${m.notes?.length ? `<p style="font-size:12px;color:#6b7280">${m.notes.map(esc).join("<br>")}</p>` : ""}`,
      { href: `${app}/pax-console?tab=reports`, label: "Open Saved reports" }, `You asked for this: ${sayWhen(when).toLowerCase()}. Change or stop it under Saved reports in PAX Intelligence.`),
  };
}

export function alertEmail(parts: readonly { kind: AlertKind; news: readonly Problem[] }[], org: string, app: string): { subject: string; html: string } {
  const all = parts.flatMap(p => p.news), SHOWN = 100;
  return {
    subject: cut(`${all[0].text}${all.length > 1 ? `, and ${all.length - 1} more` : ""} · ${org}`),
    html: page(parts.map(p => `<p style="font-weight:700;margin:16px 0 0">${esc(ALERTS[p.kind].label)}</p>${p.news.slice(0, SHOWN).map(x => `<div style="border-top:1px solid #e5e7eb;padding:8px 0"><a href="${esc(app + x.href)}" style="color:#0a2a5e;font-weight:600">${esc(x.text)}</a>${x.detail ? `<div style="font-size:13px">${esc(x.detail)}</div>` : ""}</div>`).join("")}${p.news.length > SHOWN ? `<p style="font-size:12px;color:#6b7280">and ${p.news.length - SHOWN} more</p>` : ""}`).join(""),
      { href: `${app}/pax-console?tab=alerts`, label: "Open Alerts" }, "You are told once when each of these starts, not again while it lasts. Change or stop it under Alerts in PAX Intelligence."),
  };
}

/** A report on the books (receivables, payments, bills, bank) in the same shape as the others. */
export function booksModel(data: Record<string, unknown>, title: string, org: string, day: string): ReportExportModel {
  type Line = { key?: string; currency?: string; count?: number; total?: number; cells?: Record<string, number> };
  const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => !!x && typeof x === "object") : []), kindOf = (k: string, v: unknown[]): ColumnKind => (v.some(x => typeof x === "string") ? "text" : /count|^n$|days|invoices|bills|payments|matched/i.test(k) ? "int" : "money");
  const plain = (name: string, rows: Record<string, unknown>[]) => { const keys = Object.keys(rows[0] ?? {}).filter(k => rows.some(r => r[k] !== null && typeof r[k] !== "object")); return { heading: name, columns: keys.map(k => ({ key: k, label: (k[0].toUpperCase() + k.slice(1)).replace(/([a-z])([A-Z])/g, "$1 $2").replace(/_/g, " "), kind: kindOf(k, rows.map(r => r[k])) })), rows: rows.map(r => ({ kind: "line" as const, cells: keys.map(k => (typeof r[k] === "boolean" ? (r[k] ? "Yes" : "No") : r[k] ?? null) as string | number | null) })) }; };
  const grid = data.grid as { columns: string[]; rows: Line[]; totals: Line[]; moreRows?: number } | undefined, more = Number((grid ? grid.moreRows : data.moreGroups) ?? 0);
  const sections = grid ? [{ columns: [{ key: "key", label: "Customer", kind: "text" as const }, { key: "currency", label: "Currency", kind: "text" as const }, ...grid.columns.map(c => ({ key: c, label: c, kind: "money" as const })), { key: "total", label: "Total", kind: "money" as const }], rows: [...grid.rows.map(r => ({ kind: "line" as const, r })), ...grid.totals.map(r => ({ kind: "total" as const, r: { ...r, key: "Total" } }))].map(({ kind, r }) => ({ kind, cells: [r.key ?? "", r.currency ?? "", ...grid.columns.map(c => r.cells?.[c] ?? 0), r.total ?? 0] })) }]
    : ([["Totals", data.totals], ["", data.groups], ["", data.accounts]] as const).map(([n, v]) => [n, list(v)] as const).filter(([, v]) => v.length).map(([n, v]) => plain(n, v));
  return { title, entity: org, currency: null, periodLine: `As at ${sayDay(day)}`, fileBase: "Report", params: [], sections: sections.length ? sections : [{ columns: [], rows: [] }], notes: [more ? `${more} smaller rows are not shown; the totals include them.` : "", typeof data.note === "string" ? data.note : ""].filter(Boolean) };
}
