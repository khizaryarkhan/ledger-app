/**
 * The testing report (pure rules; docs/testing-report-challan-design.md). Figures are compared only with limits
 * someone set: a blank limit means "recorded only", never an invented verdict. Trims carry no fabric metrics.
 */

export const RESULTS = ["Pass", "Hold", "Fail"] as const;
export type Result = (typeof RESULTS)[number];
/** The name the verdict is recorded under on each batch, so the delivery block sees it. */
export const REPORT_CHECK = "Testing report";

export type Limits = {
  gsmTolPct: number | null; widthTolPct: number | null;
  shrinkLPct: number | null; shrinkWPct: number | null; torquePct: number | null;
  minFastness: number | null; phMin: number | null; phMax: number | null;
};
export const NO_LIMITS: Limits = { gsmTolPct: null, widthTolPct: null, shrinkLPct: null, shrinkWPct: null, torquePct: null, minFastness: null, phMin: null, phMax: null };

type Metric = { key: string; label: string; min: number; max: number; step?: number; fabricOnly?: boolean };
export const METRICS: Metric[] = [
  { key: "finGsm", label: "Finished GSM", min: 1, max: 2000, fabricOnly: true },
  { key: "finWidth", label: "Finished width", min: 1, max: 500, fabricOnly: true },
  { key: "shrinkL", label: "Length change %", min: -50, max: 50, fabricOnly: true },
  { key: "shrinkW", label: "Width change %", min: -50, max: 50, fabricOnly: true },
  { key: "torque", label: "Torque %", min: -50, max: 50, fabricOnly: true },
  { key: "washChange", label: "Wash: colour change", min: 1, max: 5, step: 0.5 },
  { key: "washStain", label: "Wash: staining", min: 1, max: 5, step: 0.5 },
  { key: "rubDry", label: "Rubbing: dry", min: 1, max: 5, step: 0.5 },
  { key: "rubWet", label: "Rubbing: wet", min: 1, max: 5, step: 0.5 },
  { key: "ph", label: "Core pH", min: 0, max: 14 },
];
export const metricsFor = (trim: boolean) => METRICS.filter(m => !(trim && m.fabricOnly));

export type LineFigures = Partial<Record<string, number | null>>;
export type LineRequired = { trim: boolean; reqGsm: number | null; reqWidth: number | null };

/** The figures of one line as typed: blanks dropped, anything outside its scale refused. Trims keep no fabric metric. */
export function readFigures(input: Record<string, unknown> | null | undefined, trim: boolean, label: string): { figures: LineFigures } | { error: string } {
  const figures: LineFigures = {};
  for (const m of metricsFor(trim)) {
    const raw = input?.[m.key];
    if (raw === null || raw === undefined || String(raw).trim() === "") continue;
    const v = Number(raw);
    if (!Number.isFinite(v) || v < m.min || v > m.max) return { error: `${label}: ${m.label} must be between ${m.min} and ${m.max}.` };
    if (m.step && Math.abs(v / m.step - Math.round(v / m.step)) > 1e-9) return { error: `${label}: ${m.label} goes in half grades.` };
    figures[m.key] = Math.round(v * 100) / 100;
  }
  return { figures };
}

/** What is outside its limit, and what a limit asks for that was not recorded. */
export function lineVerdict(req: LineRequired, f: LineFigures, l: Limits): { failures: string[]; missing: string[] } {
  const failures: string[] = [], missing: string[] = [];
  const check = (key: string, limited: boolean, ok: (v: number) => boolean, why: string) => {
    if (!limited) return;
    const v = f[key];
    if (v === null || v === undefined) missing.push(METRICS.find(m => m.key === key)!.label);
    else if (!ok(v)) failures.push(why);
  };
  if (!req.trim) {
    const within = (required: number, tol: number) => (v: number) => (Math.abs(v - required) / required) * 100 <= tol + 1e-9;
    check("finGsm", !!req.reqGsm && l.gsmTolPct != null, within(req.reqGsm!, l.gsmTolPct!), `GSM is more than ${l.gsmTolPct}% from the required ${req.reqGsm}`);
    check("finWidth", !!req.reqWidth && l.widthTolPct != null, within(req.reqWidth!, l.widthTolPct!), `Width is more than ${l.widthTolPct}% from the required ${req.reqWidth}`);
    check("shrinkL", l.shrinkLPct != null, v => Math.abs(v) <= l.shrinkLPct!, `Length change is over ${l.shrinkLPct}%`);
    check("shrinkW", l.shrinkWPct != null, v => Math.abs(v) <= l.shrinkWPct!, `Width change is over ${l.shrinkWPct}%`);
    check("torque", l.torquePct != null, v => Math.abs(v) <= l.torquePct!, `Torque is over ${l.torquePct}%`);
  }
  for (const key of ["washChange", "washStain", "rubDry", "rubWet"]) {
    check(key, l.minFastness != null, v => v >= l.minFastness!, `${METRICS.find(m => m.key === key)!.label} is below grade ${l.minFastness}`);
  }
  check("ph", l.phMin != null || l.phMax != null, v => (l.phMin == null || v >= l.phMin) && (l.phMax == null || v <= l.phMax), `pH is outside ${l.phMin ?? "–"} to ${l.phMax ?? "–"}`);
  return { failures, missing };
}

/** Whether any limit applies to these lines at all. When none does, the figures say nothing and a person must choose the result. */
export const isJudged = (reqs: LineRequired[], l: Limits) => reqs.some(r => lineVerdict(r, {}, l).missing.length > 0);

/**
 * One line dyed in several batches is measured several times. The figure that speaks for it is the one furthest from what was
 * asked for (the last one when nothing was), so a good batch never hides a bad one.
 */
export function worstOf(values: number[], required: number | null): number | null {
  if (!values.length) return null;
  if (!required) return values[values.length - 1];
  return values.reduce((w, v) => (Math.abs(v - required) > Math.abs(w - required) ? v : w));
}

export function computedResult(lines: { failures: string[]; missing: string[] }[]): Result {
  if (lines.some(l => l.failures.length)) return "Fail";
  return lines.some(l => l.missing.length) ? "Hold" : "Pass";
}

/**
 * The verdict recorded. The lab may hold anything. Only an admin may pass a Fail, and must say why; a Hold for a
 * missing figure is cleared by entering the figure, never by override.
 */
export function finalResult(computed: Result, asked: string | null | undefined, isAdmin: boolean, reason: string | null | undefined, anyMissing = false):
  { result: Result; concession: string | null } | { error: string } {
  if (!asked || asked === computed) return { result: computed, concession: null };
  if (asked === "Hold") return { result: "Hold", concession: null };
  if (asked === "Fail") return { result: "Fail", concession: null };
  if (asked !== "Pass") return { error: "Unknown result." };
  if (computed === "Hold" || anyMissing) return { error: "A figure with a limit is missing. Enter it, or leave the report on Hold." };
  if (!isAdmin) return { error: "Only an admin can pass a failed report." };
  const why = String(reason ?? "").trim();
  if (!why) return { error: "Give the concession reason." };
  return { result: "Pass", concession: why.slice(0, 255) };
}

const LIMIT_BOUNDS: Record<keyof Limits, [number, number]> = {
  gsmTolPct: [0, 50], widthTolPct: [0, 50], shrinkLPct: [0, 50], shrinkWPct: [0, 50], torquePct: [0, 50],
  minFastness: [1, 5], phMin: [0, 14], phMax: [0, 14],
};

export function readLimits(input: Record<string, unknown> | null | undefined): { limits: Limits } | { error: string } {
  const limits = { ...NO_LIMITS };
  for (const key of Object.keys(LIMIT_BOUNDS) as (keyof Limits)[]) {
    const raw = input?.[key];
    if (raw === null || raw === undefined || String(raw).trim() === "") continue;
    const v = Number(raw), [min, max] = LIMIT_BOUNDS[key];
    if (!Number.isFinite(v) || v < min || v > max) return { error: `A limit must be between ${min} and ${max}.` };
    limits[key] = v;
  }
  if (limits.phMin != null && limits.phMax != null && limits.phMin > limits.phMax) return { error: "The lowest pH is above the highest." };
  return { limits };
}

/** The exporter's limit, else the organisation's, figure by figure. */
export function mergeLimits(own: Partial<Limits> | null | undefined, org: Partial<Limits> | null | undefined, orgGsmTolPct: number | null): Limits {
  const out = { ...NO_LIMITS };
  for (const key of Object.keys(out) as (keyof Limits)[]) out[key] = own?.[key] ?? org?.[key] ?? null;
  out.gsmTolPct ??= orgGsmTolPct;
  return out;
}
