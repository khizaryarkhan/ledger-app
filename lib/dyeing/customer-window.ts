/**
 * Customer window (pure): what a customer is told about their work, in their words, and how their answer to a lab dip is read.
 * Everything here is written for somebody outside the dye house: no machine, formula, price or internal reason ever passes through.
 */

import { DIP_DECISIONS, DIP_REASONS, type DipDecision } from "@/lib/dyeing/lab-dips";
import type { JobStage } from "@/lib/dyeing/job-flow";

export const WINDOW_STEPS = ["ordered", "received", "approval", "dyeing", "finishing", "ready", "delivered"] as const;
export type WindowStep = (typeof WINDOW_STEPS)[number];
export const STEP_TEXT: Record<WindowStep, string> = {
  ordered: "Waiting for your fabric", received: "Fabric received", approval: "Awaiting your approval", dyeing: "Dyeing", finishing: "Finishing and checks", ready: "Ready to deliver", delivered: "Delivered",
};
/** Our own stages, folded into the steps a customer can follow. Invoicing is ours, so for them the goods are simply delivered. */
const OF_STAGE: Record<JobStage, WindowStep> = {
  ordered: "ordered", waiting: "received", plan: "received", planned: "received", dyeing: "dyeing", finishing: "finishing", check: "finishing", ready: "ready", invoice: "delivered", closed: "delivered",
};
export const stepOf = (stage: JobStage): WindowStep => OF_STAGE[stage];

const SMALL_KG = 0.01;
/** Where a colour stands: at the step of its goods that are furthest behind, so "Delivered" always means all of it. */
export function colourStep(c: { toCome: number; received: number; delivered: number; inLots: number; stages: JobStage[] }): WindowStep {
  const at: WindowStep[] = c.stages.map(stepOf);
  if (c.toCome > SMALL_KG && c.received <= SMALL_KG) return "ordered";
  if (c.received - c.inLots > SMALL_KG && c.delivered < c.received - SMALL_KG) at.push("received");
  if (!at.length) return c.received > SMALL_KG && c.delivered >= c.received - SMALL_KG ? "delivered" : c.received > SMALL_KG ? "received" : "ordered";
  const behind = at.reduce((a, b) => (WINDOW_STEPS.indexOf(b) < WINDOW_STEPS.indexOf(a) ? b : a));
  // What is here may all be finished while more fabric is still to come.
  return behind === "delivered" && c.toCome > SMALL_KG ? "ordered" : behind;
}

/** The lab dip of a colour that is not approved yet: with the customer, answered by them and not saved by us, or still with our lab. */
export type DipState = "yours" | "answered" | "ours" | null;
/** Fabric that is here but may not be dyed yet stands at the approval, so the page says who the work is waiting for. */
export const withApproval = (step: WindowStep, dip: DipState): WindowStep => (step === "received" && dip ? "approval" : step);
export const stepText = (step: WindowStep, dip: DipState): string =>
  step !== "approval" || dip === "yours" ? STEP_TEXT[step] : dip === "answered" ? "Your answer is being saved" : "Colour being matched";

/** The latest of the dates given for one colour: its order's, and those of the dye lots it became. */
export const latestDate = (dates: (string | null | undefined)[]): string | null => dates.filter((d): d is string => !!d).sort().pop() ?? null;
/** What to say about the date. One that has passed is not shown as if it still held. */
export function expected(due: string | null, step: WindowStep, today: string): { date: string } | { passed: string } | null {
  if (!due || step === "delivered") return null;
  if (due >= today) return { date: due };
  return step === "ready" ? null : { passed: due };
}

export type WindowReply = { dipId: string; decision: DipDecision; reason: string | null; saidBy: string; note: string | null };
const isUuid = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const clean = (v: unknown) => (typeof v === "string" ? v.replace(/[\s\u0000-\u001f\u007f]+/g, " ").trim() : "");

/** The answer as typed by somebody we cannot see: only what is on the form is read, and it must say who is answering. */
export function readReply(raw: any): { reply: WindowReply } | { error: string } {
  if (!isUuid(raw?.dipId)) return { error: "Choose the lab dip you are answering." };
  if (!DIP_DECISIONS.includes(raw?.decision)) return { error: "Choose your answer." };
  const saidBy = clean(raw?.saidBy), note = clean(raw?.note), decision = raw.decision as DipDecision;
  if (!saidBy) return { error: "Please give your name." };
  if (saidBy.length > 80) return { error: "Keep the name under 80 characters." };
  if (note.length > 500) return { error: "Keep the note under 500 characters." };
  const reason = decision === "Approved" ? null : clean(raw?.reason);
  if (reason !== null && !Object.prototype.hasOwnProperty.call(DIP_REASONS, reason)) return { error: "Say what is wrong with the colour." };
  return { reply: { dipId: raw.dipId, decision, reason, saidBy, note: note || null } };
}

/** How the lab reads it: "Ali approved option B". */
export function replyText(r: { decision: string; saidBy: string; reason: string | null }, option?: string): string {
  const what = option ? ` option ${option}` : " it";
  if (r.decision === "Approved") return `${r.saidBy} approved${what}`;
  const why = r.reason ? `: ${(DIP_REASONS[r.reason] ?? r.reason).toLowerCase()}` : "";
  return r.decision === "Adjust" ? `${r.saidBy} asked to change${what}${why}` : `${r.saidBy} rejected${what}${why}`;
}

export const WINDOW_DAYS = 180;

/** How much waits on their page, when an email does not already say it: `named` = the colour this email is about is one of them. */
export function waitingText(colours: number, named: boolean): string {
  if (colours <= (named ? 1 : 0)) return "";
  return `${colours} ${colours === 1 ? "colour waits" : "colours wait"} for your approval on your page${named ? ", this one included" : ""}.`;
}

/** The button of an email about a lab dip: it opens the customer's whole page, never one lab dip, and must read that way. */
export const DIP_BUTTON = "Open your page to approve";

export const MAIL_SUBJECT_MAX = 150, MAIL_TEXT_MAX = 2000;
/** What we first write to a customer about a lab dip that is on its way, or still waits for them. The person sending it may change every word. */
export function dipMail(colour: string, ref: string | null, options: string[], again: boolean): { subject: string; message: string } {
  const many = options.length > 1, what = `${many ? `${options.length} lab dips` : "the lab dip"} for ${colour}${ref ? ` (your number ${ref})` : ""}`, it = many ? "them" : "it";
  return {
    subject: `${again ? "Reminder: please" : "Please"} approve the lab dip for ${colour}`,
    message: [again ? `${what[0].toUpperCase()}${what.slice(1)} ${many ? "are" : "is"} waiting for your approval.` : `We have sent you ${what}.`,
      `Please check the colour on the dyed piece itself, then open your page to approve ${it} or ask for a change. We dye only after you approve.`].join("\n\n"),
  };
}
