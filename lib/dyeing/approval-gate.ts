/** Bulk fabric and the customer's approved shade (pure): whether a received line must go to the lab first, and what an approval card says. */

import { askedLabDip } from "@/lib/dyeing/orders";
import { requiresLabDip } from "@/lib/dyeing/preflight";
import type { LabDip } from "@/lib/dyeing/dye-lot";

export const APPROVAL_RULES = ["off", "warn", "hold"] as const;
export type ApprovalRule = (typeof APPROVAL_RULES)[number];
export const APPROVAL_RULE_LABELS: Record<ApprovalRule, string> = {
  off: "Off: nothing extra is asked", warn: "Warn: the lab and the planner are told, dyeing may go on", hold: "Hold: the dye lot waits for the approval",
};
export const ruleOf = (v: unknown): ApprovalRule => ((APPROVAL_RULES as readonly unknown[]).includes(v) ? (v as ApprovalRule) : "off");

export type GateLine = {
  /** A current approval covers this fabric in this shade. */
  approved: boolean;
  /** What the store saw: "yes", "no", or null when it was not checked. */
  fabricCheck: string | null;
  /** The lab has tested this lot since, which settles a "no". */
  tested: boolean;
  orderDip: string | null; processes: string[] | null;
};
export type LabNeed = "looks_different" | "no_approval";
export const LAB_NEED_TEXT: Record<LabNeed, string> = {
  looks_different: "The store says it does not look like the approved fabric. The lab should test it.",
  no_approval: "No approved colour for this fabric yet.",
};

/** Why a line must go to the lab before it is dyed; null = it is ready for the planner. A store's "no" always counts, whatever the setting. */
export function labNeed(l: GateLine, rule: ApprovalRule, listed: string[] | null): LabNeed | null {
  if (l.fabricCheck === "no" && !l.tested) return "looks_different";
  if (rule === "off" || l.approved || l.orderDip === "approved" || l.orderDip === "not_needed") return null;
  // A process not stated yet could be any of them.
  return !l.processes?.length || requiresLabDip(l.processes, listed) ? "no_approval" : null;
}

/** The lab dip a dye lot of these lines starts with. An approval speaks for the lot only when it covers every line, so `whole` is false when lines join a lot that already has some. */
export function startingDip(lines: GateLine[], rule: ApprovalRule, listed: string[] | null, whole = true): LabDip | null {
  if (rule === "hold" && lines.some(l => labNeed(l, rule, listed))) return "pending";
  const asked = askedLabDip(lines.map(l => l.orderDip));
  if (asked) return asked;
  return whole && lines.length > 0 && lines.every(l => l.approved && !labNeed(l, rule, listed)) ? "approved" : null;
}

const CODE = /^[0-9a-f]{32}$/;
export const CARD_PATH = "/supply-chain/approval-card/";
/** What was scanned or typed: the card's address, its code, or the approval number written on it. */
export function readCard(raw: unknown): { code: string } | { no: string } | null {
  const text = String(raw ?? "").replace(/[\u0000-\u001f]/g, "").trim().slice(0, 400);
  if (!text) return null;
  const last = (text.split(CARD_PATH)[1] ?? text).split(/[?#/]/)[0].toLowerCase();
  return CODE.test(last) ? { code: last } : { no: text.slice(0, 32) };
}

/** Grey GSM this far from the tested GSM suggests it is another fabric; null = nothing to say. */
export function gsmLooksOff(greyGsm: number | null, testedGsm: number | null, tolerancePct: number | null): boolean {
  return !!greyGsm && !!testedGsm && tolerancePct != null && Math.abs(greyGsm - testedGsm) / testedGsm * 100 > tolerancePct;
}
