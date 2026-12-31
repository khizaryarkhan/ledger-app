/**
 * "Send me this every Monday" and "tell me when…", asked in the chat (pure). It only fills in a small form on the screen: the person presses
 * the button, and nothing is set up before that.
 */

import { z } from "zod";
import { ALERTS, ALERT_KINDS, SEND_HOURS, WEEKDAYS, sayWhen, type AlertKind, type When } from "@/lib/pax/messages";
import { describeReport, type ReportRequest } from "@/lib/pax/dyeing/catalog";

export type MessageOffer = { what: "report"; title: string; report: ReportRequest; on: string; when: When } | { what: "alert"; kind: AlertKind; threshold: number | null };

export const MESSAGE_TOOL_NAME = "offer_message";
export const messageTool = {
  type: "function" as const,
  function: {
    name: MESSAGE_TOOL_NAME,
    description:
      "Offer to email the user a dye house report at set times, or to alert them when something goes wrong. It fills in a small form; NOTHING is set up until they press its button. Only for the user themselves, to their own address. " +
      `what report: the report shown last in this conversation. If the one they mean is not shown yet, first ask ask_dyeing_agents for it with complete false, then call this in the next step. Give days (weekday names) for weekly, all seven for every day, or monthDay (1 to 28), and hour (${SEND_HOURS[0]} to ${SEND_HOURS[SEND_HOURS.length - 1]}); leave out what they did not say. ` +
      `what alert: ${ALERT_KINDS.map(k => `${k} = ${ALERTS[k].label.toLowerCase()}`).join("; ")}. Give threshold when they named a figure. There are no other alerts: for anything else say so.`,
    parameters: {
      type: "object", additionalProperties: false, required: ["what"],
      properties: {
        what: { type: "string", enum: ["report", "alert"] }, title: { type: "string", description: "A short name for the report." }, days: { type: "array", items: { type: "string", enum: [...WEEKDAYS] } }, monthDay: { type: "integer", minimum: 1, maximum: 28 },
        hour: { type: "integer", minimum: 0, maximum: 23 }, alert: { type: "string", enum: [...ALERT_KINDS] }, threshold: { type: "number" },
      },
    },
  },
};
const ARGS = z.object({ what: z.enum(["report", "alert"]), title: z.string().trim().max(80).optional(), days: z.array(z.enum(WEEKDAYS)).min(1).max(7).optional(), monthDay: z.number().int().min(1).max(28).optional(), hour: z.number().int().min(0).max(23).optional(), alert: z.enum(ALERT_KINDS).optional(), threshold: z.number().optional() }).strict();

export function readOffer(raw: unknown, shown: readonly ReportRequest[], askedOn: string, may: readonly AlertKind[]): { ok: true; offer: MessageOffer; text: string } | { ok: false; text: string } {
  const p = ARGS.safeParse(raw), no = (text: string) => ({ ok: false as const, text });
  if (p.success === false) return no(`Refused: ${p.error.issues[0]?.path.join(".")} ${p.error.issues[0]?.message}`);
  const a = p.data, after = "A form is on the user's screen. It is NOT set up yet: say in one sentence what it is filled in with, and ask them to press the button.";
  if (a.what === "alert") {
    if (!a.alert) return no("Refused: say which alert.");
    if (!may.includes(a.alert)) return no("Refused: tell the user that their access does not include the figures behind this alert.");
    const l = ALERTS[a.alert].limit, threshold = l ? a.threshold ?? l.start : null;
    if (l && !(threshold! >= l.min && threshold! <= l.max)) return no(`Refused: the figure must be from ${l.min} to ${l.max}.`);
    return { ok: true, offer: { what: "alert", kind: a.alert, threshold }, text: `${after} Alert: ${ALERTS[a.alert].label}${l ? `, ${l.label} ${threshold}` : ""}. ${ALERTS[a.alert].what} Checked every hour from 6:00 to 21:00.` };
  }
  const report = shown[shown.length - 1];
  if (!report) return no(`Refused: no report is on the screen yet. Ask ask_dyeing_agents for it first, with complete false, then call ${MESSAGE_TOOL_NAME}.`);
  if (a.days && a.monthDay) return no("Refused: give days of the week or one day of the month, not both.");
  if (a.hour != null && !(SEND_HOURS as readonly number[]).includes(a.hour)) return no(`Refused: tell the user it can be sent from ${SEND_HOURS[0]}:00 to ${SEND_HOURS[SEND_HOURS.length - 1]}:00.`);
  const when: When = { ...(a.monthDay ? { monthDay: a.monthDay } : { days: a.days ? a.days.map(d => WEEKDAYS.indexOf(d) + 1) : [1] }), hour: a.hour ?? 8 };
  return { ok: true, offer: { what: "report", title: a.title || describeReport(report).slice(0, 80), report, on: askedOn, when }, text: `${after} Report: ${describeReport(report)}. ${sayWhen(when)}.${a.days || a.monthDay ? "" : " They did not name a day, so it is filled in with Monday."}${a.hour == null ? " They did not name an hour, so it is filled in with 8:00." : ""}` };
}
