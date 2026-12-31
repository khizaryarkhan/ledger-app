/**
 * Rework returns (pure rules; docs/prd-receiving.md, slice 2): goods the exporter sends back after delivery.
 *
 * Custody only: the returned weight goes back on the ORIGINAL lot so it can be batched again. Nothing carries a cost or
 * posts. A batch taking returned goods (`from_return`) holds its quantity like a first batch; it and its re-runs belong
 * to the rework stream (`rework_line_id`), whose weight and loss are kept apart from first-pass figures.
 */

import { roundQty } from "@/lib/inventory/round";
import { isCalendarDay } from "@/lib/dyeing/job-card";
import { DIFF_REASONS, gatePassKey, lineFigures, weightDifference } from "@/lib/dyeing/receiving";

export const REWORK_REASONS = ["Colour re-matching", "Laser problem", "GSM or width", "Stain or spot", "Damage"] as const;
export const REWORK_FAULTS: { value: string; label: string }[] = [
  { value: "review", label: "Under review" }, { value: "dyer", label: "Dyer" }, { value: "exporter", label: "Customer" },
];
export const REWORK_WORK: { value: string; label: string }[] = [
  { value: "redye", label: "Re-dye" }, { value: "refinish", label: "Re-finish" }, { value: "wash", label: "Wash" }, { value: "inspect", label: "Inspect first" },
];

export type ReworkLine = {
  lotId?: string | null;            // the original lot; blank with no delivery line = delivered before the app
  deliveryLineId?: string | null;
  typedLotNo?: string | null;
  itemId?: string | null;
  shadeId?: string | null;
  rollsGate?: number | string | null;
  weightGate?: number | string | null;
  method?: string | null;
  rollsReceived?: number | string | null;
  weightReceived?: number | string | null;
  rolls?: string | null;
  diffReason?: string | null;
  diffNote?: string | null;
  reason?: string | null;
  fault?: string | null;
  work?: string | null;
  overReason?: string | null;
};

export type ReworkInput = {
  partyId?: string | null;
  gatePassNo?: string | null;
  gatePassDate?: string | null;
  receivedDate?: string | null;
  receivedTime?: string | null;
  expectedDate?: string | null;
  note?: string | null;
  lines?: ReworkLine[] | null;
};

export const hasOriginal = (l: ReworkLine) => !!(l.lotId || l.deliveryLineId);

/** Kilograms returned beyond what was delivered less earlier returns (0 when within it). A warning, never a block. */
export function overReturn(weight: number, delivered: number, returnedEarlier: number): number {
  const over = roundQty(weight - Math.max(0, roundQty(delivered - returnedEarlier)));
  return over > 1e-6 ? over : 0;
}

/** Returned weight not yet in a rework batch. */
export function pendingRework(weight: number, planned: number): number {
  return Math.max(0, roundQty(weight - planned));
}

export function chargeError(fault: string, charge: boolean): string | null {
  return charge && fault !== "exporter" ? "Only a return that is the customer's fault can be charged." : null;
}

const CODES: Record<string, string> = { "colour re-matching": "off_target", "shade re-matching": "off_target", "stain or spot": "contamination", "damage": "damaged" };
/** The re-run cause a return's reason reads as, on the batch that does the rework. */
export const rerunCodeFor = (reason: string) => CODES[reason.trim().toLowerCase()] ?? "other";

const count = (n: number) => Number.isInteger(n) && n >= 1 && n <= 100000;

/** What is wrong with a rework return, in words, or null. The WHOLE input is checked before anything is written. */
export function reworkError(input: ReworkInput, weightLimitPct: number): string | null {
  if (!input.partyId) return "Choose the customer.";
  if (!gatePassKey(input.gatePassNo)) return "Enter the customer's gate pass no.";
  if (String(input.gatePassNo).trim().length > 64) return "The gate pass no. is longer than 64 characters.";
  if (!isCalendarDay(input.gatePassDate)) return "Enter a valid gate pass date.";
  if (!isCalendarDay(input.receivedDate)) return "Enter a valid received date.";
  if (input.receivedTime && !/^([01]\d|2[0-3]):[0-5]\d$/.test(input.receivedTime)) return "The received time is not a valid time.";
  if (input.expectedDate) {
    if (!isCalendarDay(input.expectedDate)) return "The Expected Completion Date is not a valid date.";
    if (input.expectedDate < input.receivedDate) return "The Expected Completion Date is before the goods arrived.";
  }
  if (String(input.note ?? "").length > 500) return "Keep the remarks under 500 characters.";
  const lines = input.lines ?? [];
  if (!lines.length) return "Add at least one line.";
  if (lines.length > 100) return "A return takes at most 100 lines.";

  for (let i = 0; i < lines.length; i++) {
    const l = lines[i], n = `Line ${i + 1}`;
    if (!hasOriginal(l)) {
      const typed = String(l.typedLotNo ?? "").trim();
      if (!typed) return `${n}: choose the original lot, or type the lot number of goods delivered before the app.`;
      if (typed.length > 64) return `${n}: the lot number is longer than 64 characters.`;
      if (!l.itemId) return `${n}: choose the material.`;
      if (!l.shadeId) return `${n}: choose the colour.`;
    }
    const reason = String(l.reason ?? "").trim();
    if (!reason) return `${n}: choose the reason it came back.`;
    if (reason.length > 60) return `${n}: the reason is longer than 60 characters.`;
    if (!REWORK_FAULTS.some(f => f.value === l.fault)) return `${n}: choose whose fault it is.`;
    if (!REWORK_WORK.some(w => w.value === l.work)) return `${n}: choose the work needed.`;

    const f = lineFigures(l);
    if (!count(f.rollsGate)) return `${n}: enter the rolls on the gate pass (at least 1).`;
    if (!(f.weightGate > 0) || !Number.isFinite(f.weightGate)) return `${n}: enter the weight on the gate pass (more than zero).`;
    if (f.rollError) return `${n}: ${f.rollError}`;
    if (f.method === "rolls" && !f.rolls.length) return `${n}: enter the weight of each roll, or receive by total.`;
    if (!count(f.rollsReceived)) return `${n}: enter the rolls received (at least 1).`;
    if (!(f.weightReceived > 0) || !Number.isFinite(f.weightReceived)) return `${n}: enter the weight received (more than zero).`;
    const diff = weightDifference(l, weightLimitPct);
    if (diff?.flagged) {
      if (!DIFF_REASONS.some(r => r.value === l.diffReason)) return `${n}: what was received differs from the gate pass. Choose a reason.`;
      if (l.diffReason === "other" && !String(l.diffNote ?? "").trim()) return `${n}: add a note saying why it differs.`;
    }
    if (String(l.diffNote ?? "").length > 255 || String(l.overReason ?? "").length > 255) return `${n}: keep notes under 255 characters.`;
  }
  return null;
}
