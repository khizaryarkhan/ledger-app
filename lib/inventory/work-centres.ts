import { MACHINE_FORMS, STEPS } from "@/lib/dyeing/routes";
import { DEPTHS } from "@/lib/dyeing/shades";
export interface CapacityFields {
  kind?: string | null; maxLoad?: string | null; minLoad?: string | null; loadUom?: string | null;
  cycleHours?: string | null; parallelUnits?: number;
  liquorRatio?: string | null;
  steps?: string[] | null; fabricForm?: string | null; changeoverMinutes?: number | null; shadeDepths?: string[] | null;
  hoursPerDay?: string | null;
}

/**
 * The optional capacity of a machine from a request body. Only fields the body names are returned, so an
 * edit form that omits them leaves them alone; "" or null clears one. Returns an error message when invalid.
 */
export function capacityFrom(b: any): { fields: CapacityFields } | { error: string } {
  const f: CapacityFields = {};
  const clear = (v: any) => v === "" || v === null;
  const qty = (v: any): string | null | undefined => {
    if (v === undefined) return undefined;
    if (clear(v)) return null;
    if (typeof v === "boolean") return undefined;
    // Rounded to the column's 6 places BEFORE the test, so 0.0000001 cannot be stored as "0" (which reads as no limit).
    const n = Math.round(Number(v) * 1e6) / 1e6;
    return Number.isFinite(n) && n > 0 && n < 1e9 ? n.toString() : undefined;
  };
  for (const k of ["maxLoad", "minLoad", "cycleHours"] as const) {
    if (b?.[k] === undefined) continue;
    const v = qty(b[k]);
    if (v === undefined) return { error: `${k === "maxLoad" ? "The largest batch" : k === "minLoad" ? "The smallest batch" : "The cycle time"} must be more than zero, or left empty.` };
    f[k] = v;
  }
  for (const [k, n] of [["kind", 16], ["loadUom", 16]] as const) {
    if (b?.[k] === undefined) continue;
    f[k] = clear(b[k]) || String(b[k]).trim() === "" ? null : String(b[k]).trim().slice(0, n);
  }
  if (b?.liquorRatio !== undefined) {
    const v = qty(b.liquorRatio);
    if (v === undefined || (v !== null && Number(v) >= 100)) return { error: "The liquor ratio must be more than zero and under 100, or left empty." };
    f.liquorRatio = v;
  }
  if (b?.steps !== undefined) {
    if (b.steps !== null && !Array.isArray(b.steps)) return { error: "Choose the steps this machine does." };
    const steps = [...new Set((b.steps ?? []).map(String))] as string[];
    if (steps.some(s => !(STEPS as readonly string[]).includes(s))) return { error: "Unknown step." };
    f.steps = steps.length ? steps : null;
  }
  if (b?.fabricForm !== undefined) {
    if (b.fabricForm && !(MACHINE_FORMS as readonly string[]).includes(b.fabricForm)) return { error: "Choose tube, open width or both." };
    f.fabricForm = b.fabricForm || null;
  }
  if (b?.changeoverMinutes !== undefined) {
    const n = clear(b.changeoverMinutes) ? null : Number(b.changeoverMinutes);
    if (n !== null && !(Number.isInteger(n) && n >= 0 && n <= 1440)) return { error: "The changeover must be whole minutes, up to 1440." };
    f.changeoverMinutes = n;
  }
  if (b?.shadeDepths !== undefined) {
    if (b.shadeDepths !== null && !Array.isArray(b.shadeDepths)) return { error: "Choose the depths." };
    const d = [...new Set((b.shadeDepths ?? []).map(String))] as string[];
    if (d.some(x => !(DEPTHS as readonly string[]).includes(x))) return { error: "Unknown depth." };
    f.shadeDepths = d.length && d.length < 3 ? d : null;
  }
  if (b?.hoursPerDay !== undefined) {
    const v = qty(b.hoursPerDay);
    if (v === undefined || (v !== null && Number(v) > 24)) return { error: "Working hours per day must be between 0 and 24, or left empty." };
    f.hoursPerDay = v;
  }
  if (b?.parallelUnits !== undefined) {
    const n = Number(b.parallelUnits);
    if (!Number.isInteger(n) || n < 1 || n > 99) return { error: "Identical machines must be a whole number from 1 to 99." };
    f.parallelUnits = n;
  }
  const max = f.maxLoad != null ? Number(f.maxLoad) : null, min = f.minLoad != null ? Number(f.minLoad) : null;
  if (max != null && min != null && min > max) return { error: "The smallest batch cannot be larger than the largest batch." };
  return { fields: f };
}

/** A non-negative hourly rate as the numeric(18,6) string it is stored as, or null if invalid. */
export const rate = (v: any): string | null => {
  const n = Number(v);
  return v === "" || v == null || !Number.isFinite(n) || n < 0 ? null : (Math.round(n * 1e6) / 1e6).toString();
};
