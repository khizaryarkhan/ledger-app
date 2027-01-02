/**
 * Emails that bring a customer to their own page. Sent only when one of our people asked for it, from the organisation's own mailbox.
 * `readTo` runs before anything is saved, so a mistyped address stops nothing half way; `tellCustomer` runs after, and a mail that fails is
 * said in words, never undoing what was saved.
 */

import { LedgerValidationError } from "@/lib/ledger";
import { logEvent } from "@/lib/audit";
import { rateLimit } from "@/lib/rate-limit";
import { sendEmail } from "@/lib/mailer";
import { letterhead } from "@/lib/dyeing/letterhead";
import { coloursToAnswer, openWindow } from "@/lib/dyeing/customer-window-server";
import { DIP_BUTTON, MAIL_SUBJECT_MAX, MAIL_TEXT_MAX, dipMail, waitingText } from "@/lib/dyeing/customer-window";

const ADDRESS = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/, MAX_TO = 5, PER_HOUR = 60;
const esc = (v: string) => v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const fail = (m: string): never => { throw new LedgerValidationError(m); };
export type Sender = { id: string | null; name: string | null };

export function readTo(raw: unknown): string[] {
  const to = String(raw ?? "").split(/[,;]/).map(x => x.trim()).filter(Boolean);
  if (!to.length || to.length > MAX_TO || to.some(x => !ADDRESS.test(x))) return fail(`Give up to ${MAX_TO} email addresses, with a comma between them.`);
  return to;
}

type Letter = { subject: (from: string) => string; lines: string[]; button: string; /** It is about one colour that waits for their answer. */ asks?: boolean };

export async function mailWindow(orgId: string, partyId: unknown, to: string[], letter: Letter, by: Sender) {
  if (!(await rateLimit(`customer-window-send:${orgId}`, PER_HOUR, 3600)).ok) return fail("Too many emails in one hour. Copy the link instead.");
  const state = await openWindow(orgId, partyId, false, by.id), from = await letterhead(orgId), url = state.window?.url;
  if (!url) return fail("The link could not be read. Make a new link first.");
  const waiting = waitingText(await coloursToAnswer(orgId, state.partyId), !!letter.asks);
  const sent = await sendEmail(orgId, {
    to: to.join(", "), subject: letter.subject(from.name).replace(/[\r\n]+/g, " "),
    body: `<div style="font-family:system-ui,-apple-system,'Segoe UI',sans-serif;font-size:14px;line-height:1.55;color:#1c1917">
      <p>Hello ${esc(state.partyName)},</p>${letter.lines.filter(Boolean).map(l => `<p>${esc(l).replace(/\n/g, "<br>")}</p>`).join("")}
      <p><a href="${esc(url)}" style="display:inline-block;background:#047857;color:#fff;text-decoration:none;font-weight:600;padding:10px 18px;border-radius:6px">${esc(letter.button)}</a></p>
      ${waiting ? `<p><b>${esc(waiting)}</b></p>` : ""}
      <p>Your page shows everything you have with us: lab dips, orders, test reports and delivery papers. We send you the same link each time, so you can save it.</p>
      <p style="font-size:12px;color:#78716c">Anyone with this link can open your page, so please share it only with people who should see your orders.</p>
      <p>${esc(from.name)}</p></div>`,
  });
  logEvent({ orgId, eventType: "customer_window_shared", customerId: state.partyId, actorId: by.id, actorName: by.name, meta: { to: to.join(", ") } }).catch(e => console.error("[audit] window sent:", e));
  return { from: sent.from, state };
}

/** After something was saved: the reason in words when the email did not go, else null. */
export async function tellCustomer(...args: Parameters<typeof mailWindow>): Promise<string | null> {
  try { await mailWindow(...args); return null; }
  catch (e: any) {
    if (!(e instanceof LedgerValidationError)) console.error("[customer-window] email failed:", e);
    return e?.message || "unknown reason";
  }
}

/** The words of the person sending it, else our own. */
export function dipLetter(colour: string, ref: string | null, own: { subject?: unknown; message?: unknown } = {}): Letter {
  const usual = dipMail(colour, ref, [], false), subject = String(own.subject ?? "").replace(/\s+/g, " ").trim().slice(0, MAIL_SUBJECT_MAX) || usual.subject, message = String(own.message ?? "").trim().slice(0, MAIL_TEXT_MAX) || usual.message;
  return { subject: from => `${subject} · ${from}`, asks: true, button: DIP_BUTTON, lines: message.split(/\n\s*\n/) };
}
