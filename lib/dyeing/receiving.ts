/**
 * Receiving an exporter's gate pass (pure rules; docs/prd-receiving.md, slice 1).
 *
 * Custody only: figures of what the gate pass said and what was received are both kept; nothing here carries a
 * cost or a value.
 */

import { roundQty } from "@/lib/inventory/round";
import { isCalendarDay } from "@/lib/dyeing/job-card";
import { parseRolls, rollTotal } from "@/lib/dyeing/rolls";

export const PROCESSES = ["Reactive", "Disperse", "Vat", "Direct", "Sulphur", "Acid", "Pigment", "Wash only"] as const;
export const FINISHES = ["Heat-set", "Bio-polish", "Peached", "Brushed", "Softened", "Compacted"] as const;

/** The dye methods chosen, in list order, each once. Null when none is. A blend may need two (Disperse and Reactive). */
export function cleanProcesses(v: unknown): string[] | null {
  const chosen = new Set(Array.isArray(v) ? v.map(String) : []);
  const out = PROCESSES.filter(p => chosen.has(p));
  return out.length ? [...out] : null;
}
/** What the lines of one lot asked for, taken together. "Wash only" drops out when any line asks to be dyed. */
export function askedProcesses(lines: (string[] | null | undefined)[]): string[] | null {
  const all = cleanProcesses(lines.flatMap(p => p ?? []));
  return all && all.length > 1 ? all.filter(p => p !== "Wash only") : all;
}
export function processesError(v: unknown): string | null {
  if (v == null) return null;
  if (!Array.isArray(v) || v.some(p => !(PROCESSES as readonly string[]).includes(String(p)))) return "Choose each process from the list.";
  if (v.includes("Wash only") && new Set(v).size > 1) return "Wash only cannot be combined with a dye process.";
  return null;
}
export const processLabel = (v: string[] | null | undefined) => (v?.length ? v.join(" + ") : null);
export const DIFF_REASONS: { value: string; label: string }[] = [
  { value: "short_rolls", label: "Short rolls" }, { value: "extra_rolls", label: "Extra rolls" },
  { value: "scale", label: "Scale difference" }, { value: "other", label: "Other" },
];
export const DEFAULT_WEIGHT_LIMIT_PCT = 1;
export const WASTAGE_BASES = ["received", "gate"] as const;

export type GatePassLine = {
  /** The customer order line these goods came against, when there is one. */
  orderLineId?: string | null;
  itemId?: string | null;
  shadeId?: string | null;
  processes?: string[] | null;
  finishes?: string[] | null;
  pdoNo?: string | null;
  styleNo?: string | null;
  exporterRef?: string | null;
  sourceLotNo?: string | null;
  dyeLotNo?: string | null;
  expectedDate?: string | null;
  reqGsm?: number | string | null;
  reqWidth?: number | string | null;
  reqWidthForm?: string | null;
  greyGsm?: number | string | null;
  greyWidth?: number | string | null;
  greyWidthForm?: string | null;
  rollsGate?: number | string | null;
  weightGate?: number | string | null;
  method?: string | null;              // total (default) | rolls
  rollsReceived?: number | string | null;
  weightReceived?: number | string | null;
  rolls?: string | null;               // roll weights when received roll by roll
  diffReason?: string | null;
  diffNote?: string | null;
  /** Does it look like the fabric the customer approved? "yes", "no", or empty when it was not checked. */
  fabricCheck?: string | null;
  fabricCheckNote?: string | null;
  descriptor?: string | null;
  wash?: string | null;
  altQty?: number | string | null;
  altUom?: string | null;
};

export type GatePassInput = {
  partyId?: string | null;
  gatePassNo?: string | null;
  gatePassDate?: string | null;
  receivedDate?: string | null;
  receivedTime?: string | null;
  expectedDate?: string | null;
  vehicle?: string | null;
  driver?: string | null;
  note?: string | null;
  locationId?: string | null;
  lines?: GatePassLine[] | null;
};

/** The key two gate pass numbers are compared by: capitals and spaces never make two passes different. */
export function gatePassKey(v: string | null | undefined): string | null {
  return String(v ?? "").replace(/\s+/g, "").toUpperCase() || null;
}
export const dyeLotKey = gatePassKey;

const blank = (v: unknown) => v === null || v === undefined || v === "";

/** The line with its received figures settled: roll by roll, they are counted and summed from the list. */
export function lineFigures(l: GatePassLine) {
  const byRolls = l.method === "rolls";
  const { rolls, error } = parseRolls(byRolls ? String(l.rolls ?? "") : "");
  return {
    method: byRolls ? "rolls" as const : "total" as const,
    rolls, rollError: error,
    rollsGate: Number(l.rollsGate), weightGate: roundQty(Number(l.weightGate)),
    rollsReceived: byRolls ? rolls.length : Number(l.rollsReceived),
    weightReceived: byRolls ? rollTotal(rolls) : roundQty(Number(l.weightReceived)),
  };
}

export type Difference = { kg: number; pct: number; weightFlag: boolean; rollFlag: boolean; flagged: boolean };

/** Received less gate pass. Flagged above the organisation's limit, or when the roll counts differ. */
export function weightDifference(l: GatePassLine, limitPct: number): Difference | null {
  const f = lineFigures(l);
  if (!(f.weightGate > 0) || !(f.weightReceived > 0)) return null;
  const kg = roundQty(f.weightReceived - f.weightGate);
  const pct = roundQty((kg / f.weightGate) * 100);
  const weightFlag = Math.abs(pct) > limitPct + 1e-9;
  const rollFlag = f.rollsGate > 0 && f.rollsReceived > 0 && f.rollsGate !== f.rollsReceived;
  return { kg, pct, weightFlag, rollFlag, flagged: weightFlag || rollFlag };
}

const count = (n: number) => Number.isInteger(n) && n >= 1 && n <= 100000;
const TEXT_LIMITS: [keyof GatePassLine, string, number][] = [
  ["pdoNo", "PDO number", 64], ["styleNo", "style number", 64], ["exporterRef", "customer's reference", 64],
  ["sourceLotNo", "customer's lot number", 64], ["dyeLotNo", "dye lot", 40], ["diffNote", "note on the difference", 255],
];

/** What is wrong with a gate pass, in words, or null. The WHOLE input is checked before anything is written. */
export function receivingError(input: GatePassInput, weightLimitPct: number): string | null {
  if (!input.partyId) return "Choose the customer.";
  const passNo = gatePassKey(input.gatePassNo);
  if (!passNo) return "Enter the customer's gate pass no.";
  if (String(input.gatePassNo).trim().length > 64) return "The gate pass no. is longer than 64 characters.";
  if (!isCalendarDay(input.gatePassDate)) return "Enter a valid gate pass date.";
  if (!isCalendarDay(input.receivedDate)) return "Enter a valid received date.";
  if (!blank(input.receivedTime) && !/^([01]\d|2[0-3]):[0-5]\d$/.test(String(input.receivedTime))) return "The received time is not a valid time.";
  if (!blank(input.expectedDate) && !isCalendarDay(input.expectedDate)) return "The Expected Completion Date is not a valid date.";
  if (String(input.vehicle ?? "").length > 40) return "Keep the vehicle under 40 characters.";
  if (String(input.driver ?? "").length > 80) return "Keep the driver's name under 80 characters.";
  const lines = input.lines ?? [];
  if (!lines.length) return "Add at least one line.";
  if (lines.length > 100) return "A receipt takes at most 100 lines.";

  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    const n = `Line ${i + 1}`;
    if (!l.itemId) return `${n}: choose the fabric or trim.`;
    if (!l.shadeId) return `${n}: choose the colour.`;
    const badProcess = processesError(l.processes);
    if (badProcess) return `${n}: ${badProcess}`;
    if ((l.finishes ?? []).some(f => !(FINISHES as readonly string[]).includes(f))) return `${n}: choose each finish from the list.`;
    for (const [key, label, max] of TEXT_LIMITS) if (String(l[key] ?? "").trim().length > max) return `${n}: the ${label} is longer than ${max} characters.`;
    if (!blank(l.expectedDate)) {
      if (!isCalendarDay(l.expectedDate)) return `${n}: the Expected Completion Date is not a valid date.`;
      if (l.expectedDate < input.receivedDate) return `${n}: the Expected Completion Date is before the goods arrived.`;
    }
    for (const [label, v, max] of [["required GSM", l.reqGsm, 2000], ["required width", l.reqWidth, 500], ["grey GSM", l.greyGsm, 2000], ["grey width", l.greyWidth, 500]] as const) {
      if (blank(v)) continue;
      const x = Number(v);
      if (!(x > 0) || !(x <= max)) return `${n}: the ${label} must be more than zero and at most ${max}.`;
    }
    for (const form of [l.reqWidthForm, l.greyWidthForm]) if (form && form !== "tube" && form !== "open") return `${n}: a width is Tube or Open.`;

    const f = lineFigures(l);
    if (!count(f.rollsGate)) return `${n}: enter the rolls on the gate pass (at least 1).`;
    if (!(f.weightGate > 0) || !Number.isFinite(f.weightGate)) return `${n}: enter the weight on the gate pass (more than zero).`;
    if (f.rollError) return `${n}: ${f.rollError}`;
    if (f.method === "rolls" && !f.rolls.length) return `${n}: enter the weight of each roll, or receive by total.`;
    if (!count(f.rollsReceived)) return `${n}: enter the rolls received (at least 1).`;
    if (!(f.weightReceived > 0) || !Number.isFinite(f.weightReceived)) return `${n}: enter the weight received (more than zero).`;

    if (!blank(l.fabricCheck) && l.fabricCheck !== "yes" && l.fabricCheck !== "no") return `${n}: say Yes, No or Not checked for the fabric.`;
    if (l.fabricCheck === "no" && !String(l.fabricCheckNote ?? "").trim()) return `${n}: say how it differs from the approved fabric.`;
    if (String(l.fabricCheckNote ?? "").trim().length > 255) return `${n}: keep the note on the fabric under 255 characters.`;

    const diff = weightDifference(l, weightLimitPct);
    if (diff?.flagged) {
      if (!DIFF_REASONS.some(r => r.value === l.diffReason)) return `${n}: what was received differs from the gate pass. Choose a reason.`;
      if (l.diffReason === "other" && !String(l.diffNote ?? "").trim()) return `${n}: add a note saying why it differs.`;
    }
    if (!blank(l.altQty)) {
      if (!(Number(l.altQty) >= 0)) return `${n}: the second measure must be zero or more.`;
      if (!String(l.altUom ?? "").trim()) return `${n}: name the unit of the second measure (for example m).`;
    }
  }
  return null;
}

/** What stays true of a line when its lot is converted or merged. The gate pass figures do not: they are of the line. */
export const CARRIED_FIELDS = [
  "receiptId", "orderLineId", "shadeId", "dyeLotId", "processes", "finishes", "pdoNo", "styleNo", "exporterRef",
  "reqGsm", "reqWidth", "reqWidthForm", "greyGsm", "greyWidth", "greyWidthForm",
] as const;
type Carried = Partial<Record<(typeof CARRIED_FIELDS)[number], unknown>>;

/** A field is kept only when every source says the same. */
export function carryReceivingFields(rows: (Carried | null | undefined)[]): Carried | null {
  if (!rows.some(Boolean)) return null;
  const out: Carried = {};
  for (const key of CARRIED_FIELDS) {
    const all = rows.map(r => JSON.stringify(r?.[key] ?? null));
    out[key] = all.every(v => v === all[0]) ? rows[0]?.[key] ?? null : null;
  }
  return out;
}
