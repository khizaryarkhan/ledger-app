/**
 * Customer orders (pure): what a customer wants dyed, before the fabric arrives. Fabrics across, colours down, kg in each cell.
 * An order moves no stock and posts nothing. How far it has got is worked out from the goods received against it, never typed.
 */

import { FINISHES, processesError } from "@/lib/dyeing/receiving";
import { LAB_DIPS, kg2, type LabDip } from "@/lib/dyeing/dye-lot";
import { isCalendarDay } from "@/lib/dyeing/job-card";

export type OrderStatus = "Open" | "Closed" | "Cancelled";
export const MAX_FABRICS = 12;
export const MAX_COLOURS = 100;
/** Goods never arrive to the exact kg: from this share of what was ordered, a colour counts as received in full. */
export const RECEIVED_ENOUGH = 0.98;
/** Weights shared over lots and batches may differ by a few hundredths of a kg. */
const SMALL_KG = 0.05;

// ── what is typed ──

export type OrderFabricInput = {
  id?: string | null; itemId?: string | null; styleNo?: string | null;
  reqGsm?: number | string | null; reqWidth?: number | string | null; reqWidthForm?: string | null;
  processes?: string[] | null; finishes?: string[] | null;
};
/** `kg` is in the order of the fabrics; blank means this colour does not use that fabric. */
export type OrderColourInput = { id?: string | null; shadeId?: string | null; labDip?: string | null; expectedDate?: string | null; kg?: (number | string | null)[] | null };
export type OrderInput = {
  partyId?: string | null; customerRef?: string | null; orderDate?: string | null; expectedDate?: string | null; note?: string | null;
  fabrics?: OrderFabricInput[] | null; colours?: OrderColourInput[] | null;
  /** The version the form was opened on, so two people cannot overwrite each other. */
  updatedAt?: string | null;
};

const blank = (v: unknown) => v === null || v === undefined || v === "";
export const cellKg = (v: unknown): number => (blank(v) ? 0 : kg2(Number(v)));

/** Two order numbers that differ only in capitals and spaces are one order. */
export const orderRefKey = (v: string | null | undefined): string | null => String(v ?? "").replace(/\s+/g, "").toUpperCase() || null;

/** What is wrong with an order, in words, or null. The whole order is checked before anything is written. */
export function orderError(o: OrderInput): string | null {
  if (!o.partyId) return "Choose the customer.";
  if (String(o.customerRef ?? "").trim().length > 64) return "Keep the customer's order number under 64 characters.";
  if (!isCalendarDay(o.orderDate)) return "Enter a valid order date.";
  if (!blank(o.expectedDate)) {
    if (!isCalendarDay(o.expectedDate)) return "The Expected Completion Date is not a valid date.";
    if (o.expectedDate! < o.orderDate!) return "The Expected Completion Date is before the order date.";
  }
  if (String(o.note ?? "").length > 1000) return "Keep the remarks under 1,000 characters.";
  const fabrics = o.fabrics ?? [], colours = o.colours ?? [];
  if (!fabrics.length) return "Add at least one fabric.";
  if (fabrics.length > MAX_FABRICS) return `An order takes at most ${MAX_FABRICS} fabrics.`;
  if (!colours.length) return "Add at least one colour.";
  if (colours.length > MAX_COLOURS) return `An order takes at most ${MAX_COLOURS} colours.`;

  for (let i = 0; i < fabrics.length; i++) {
    const f = fabrics[i], n = `Fabric ${i + 1}`;
    if (!f.itemId) return `${n}: choose the material.`;
    if (String(f.styleNo ?? "").trim().length > 64) return `${n}: the style number is longer than 64 characters.`;
    for (const [label, v, max] of [["required GSM", f.reqGsm, 2000], ["required width", f.reqWidth, 500]] as const) {
      if (blank(v)) continue;
      const x = Number(v);
      if (!(x > 0) || !(x <= max)) return `${n}: the ${label} must be more than zero and at most ${max}.`;
    }
    if (f.reqWidthForm && f.reqWidthForm !== "tube" && f.reqWidthForm !== "open") return `${n}: a width is Tube or Open.`;
    const bad = processesError(f.processes);
    if (bad) return `${n}: ${bad}`;
    if ((f.finishes ?? []).some(x => !(FINISHES as readonly string[]).includes(x))) return `${n}: choose each treatment from the list.`;
  }

  const shades = new Set<string>();
  for (let i = 0; i < colours.length; i++) {
    const c = colours[i], n = `Colour ${i + 1}`;
    if (!c.shadeId) return `${n}: choose the colour.`;
    if (shades.has(c.shadeId)) return `${n}: that colour is already in this order. Put its kg on one row.`;
    shades.add(c.shadeId);
    if (c.labDip && !(LAB_DIPS as readonly string[]).includes(c.labDip)) return `${n}: choose the lab dip from the list.`;
    if (!blank(c.expectedDate) && !isCalendarDay(c.expectedDate)) return `${n}: the completion date is not a valid date.`;
    const kgs = c.kg ?? [];
    if (kgs.length > fabrics.length) return `${n}: there are more weights than fabrics.`;
    for (const v of kgs) if (!blank(v) && !(Number(v) >= 0 && Number(v) <= 1_000_000)) return `${n}: enter each weight in kg, or leave it empty.`;
    if (!kgs.some(v => cellKg(v) > 0)) return `${n}: enter the kg of at least one fabric.`;
  }
  const unused = fabrics.findIndex((_, i) => !colours.some(c => cellKg(c.kg?.[i]) > 0));
  if (unused >= 0) return `Fabric ${unused + 1}: no colour has any kg of it. Enter the kg or remove the fabric.`;
  return null;
}

// ── how far a colour has got ──

/** Kg all measured as grey weight: `delivered` includes the process loss that left with the goods, so it adds up to what came in. */
export type LineProgress = { ordered: number; received: number; inLots: number; delivered: number };
export type ColourState = "waiting" | "part" | "work" | "done" | "none";
export const COLOUR_STATE_LABELS: Record<ColourState, string> = {
  waiting: "Waiting for fabric", part: "Part received", work: "In work", done: "Delivered", none: "Not received",
};

export const sumLines = (lines: LineProgress[]): LineProgress => lines.reduce((s, l) => ({
  ordered: kg2(s.ordered + l.ordered), received: kg2(s.received + l.received), inLots: kg2(s.inLots + l.inLots), delivered: kg2(s.delivered + l.delivered),
}), { ordered: 0, received: 0, inLots: 0, delivered: 0 });

/** Kg of one fabric still to come. Nothing is expected once the order is closed, or once nearly all of it is here. */
export function stillToCome(l: LineProgress, status: OrderStatus): number {
  if (status !== "Open" || l.received >= l.ordered * RECEIVED_ENOUGH) return 0;
  return kg2(l.ordered - l.received);
}

export function colourState(lines: LineProgress[], status: OrderStatus): ColourState {
  const t = sumLines(lines);
  if (t.received <= SMALL_KG) return status === "Open" ? "waiting" : "none";
  if (lines.some(l => stillToCome(l, status) > 0)) return "part";
  return t.delivered >= t.received - SMALL_KG ? "done" : "work";
}

export type OrderAction = "labdip" | "receive" | "lot";
export type OrderNext = { action: OrderAction; label: string; detail: string };

/** What can be done for a colour now, the first thing first. The lab dip leads: it takes days, and it can be settled before any fabric is here. */
export function colourSteps(c: { lines: LineProgress[]; labDip: string | null }, status: OrderStatus): OrderNext[] {
  if (status === "Cancelled") return [];
  const out: OrderNext[] = [];
  const t = sumLines(c.lines), state = colourState(c.lines, status);
  if (c.labDip === "pending" && state !== "done" && state !== "none") out.push({ action: "labdip", label: "Approve the lab dip", detail: "Dyeing cannot start until the customer approves it." });
  const loose = kg2(t.received - t.inLots);
  if (loose > SMALL_KG) out.push({ action: "lot", label: "Make the dye lot", detail: `${loose} kg is here and not in a dye lot.` });
  const due = kg2(c.lines.reduce((s, l) => s + stillToCome(l, status), 0));
  if (due > 0) out.push({ action: "receive", label: "Receive the fabric", detail: `${due} kg is still to come.` });
  return out;
}

export type OrderTab = "waiting" | "work" | "done" | "cancelled";
export function orderTab(status: OrderStatus, states: ColourState[]): OrderTab {
  if (status === "Cancelled") return "cancelled";
  if (states.some(s => s === "waiting" || s === "part")) return "waiting";
  return states.some(s => s === "work") ? "work" : "done";
}

/** The lab dip a dye lot starts with, from the orders its goods came against. Pending wins: it is the one that stops dyeing. */
export function askedLabDip(dips: (string | null | undefined)[]): LabDip | null {
  return (["pending", "approved", "not_needed"] as const).find(d => dips.includes(d)) ?? null;
}

/**
 * What a dye lot's lab dip becomes when the orders behind it change: undefined leaves it. One dye lot may hold goods of two orders, so it is
 * released only when none of them still waits; and one already being dyed is never sent back to waiting.
 */
export function dyeLotDip(current: string | null, dips: (string | null)[], started: boolean): LabDip | null | undefined {
  const asked = askedLabDip(dips);
  if (asked === current || (asked === "pending" && started) || (asked === null && current !== "pending")) return undefined;
  return asked;
}

/** What a receiving line does to its order line, in words. Goods over the order are said, never refused: they are at the gate. */
export function receivingAgainst(ordered: number, before: number, now: number): { text: string; over: boolean } {
  const left = kg2(ordered - before - now);
  const past = before > 0 ? `, ${kg2(before)} kg received before` : "";
  if (left < -SMALL_KG) return { text: `Ordered ${kg2(ordered)} kg${past}. This is ${kg2(-left)} kg more than was ordered.`, over: true };
  if (!(now > 0)) return { text: `Ordered ${kg2(ordered)} kg${past}. ${kg2(Math.max(0, ordered - before))} kg to come.`, over: false };
  return { text: `Ordered ${kg2(ordered)} kg${past}. ${left > SMALL_KG ? `${left} kg will still be to come.` : "That completes it."}`, over: false };
}
