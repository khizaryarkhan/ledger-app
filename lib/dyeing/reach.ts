/**
 * Can the required GSM be reached at the required width? (pure; a warning only, never a block).
 *
 * ratio = (grey GSM x (1 - loss) x grey width) / (required width x required GSM), a tube width doubled first.
 * It is the length factor needed: below 1 the cloth must shorten, above 1 lengthen. The limits are the
 * organisation's own, per process. Without them there is no verdict: none is ever invented.
 */

export type WidthForm = "tube" | "open";
export type ProcessLimit = { lossPct: number; maxShortenPct: number; maxLengthenPct: number };
export type Verdict = "Reachable" | "Borderline" | "Unlikely";

export type ReachInput = {
  greyGsm?: number | null; greyWidth?: number | null; greyForm?: WidthForm | null;
  requiredGsm?: number | null; requiredWidth?: number | null; requiredForm?: WidthForm | null;
};

export type ReachResult = {
  ratio: number;
  /** Length change needed, percent: negative shortens. */
  changePct: number;
  verdict: Verdict | null;
  /** GSM reachable at the required width within the length limits. */
  gsmRange: [number, number] | null;
  lossAssumedZero: boolean;
};

const EPS = 1e-9;
const positive = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null);
const openWidth = (width: number, form: WidthForm | null | undefined) => (form === "tube" ? width * 2 : width);

export function reachCheck(input: ReachInput, limit: ProcessLimit | null | undefined): ReachResult | null {
  const greyGsm = positive(input.greyGsm), greyWidth = positive(input.greyWidth);
  const reqGsm = positive(input.requiredGsm), reqWidth = positive(input.requiredWidth);
  if (!greyGsm || !greyWidth || !reqGsm || !reqWidth) return null;

  const loss = limit ? limit.lossPct / 100 : 0;
  const atSameLength = (greyGsm * (1 - loss) * openWidth(greyWidth, input.greyForm)) / openWidth(reqWidth, input.requiredForm);
  const ratio = atSameLength / reqGsm;
  const changePct = (ratio - 1) * 100;
  if (!limit) return { ratio, changePct, verdict: null, gsmRange: null, lossAssumedZero: true };

  const allowed = changePct < 0 ? limit.maxShortenPct : limit.maxLengthenPct;
  const size = Math.abs(changePct);
  const verdict: Verdict = size <= allowed * 0.75 + EPS ? "Reachable" : size <= allowed * 1.25 + EPS ? "Borderline" : "Unlikely";
  const shortest = 1 - limit.maxShortenPct / 100;
  const gsmRange: [number, number] | null = shortest > 0
    ? [atSameLength / (1 + limit.maxLengthenPct / 100), atSameLength / shortest] : null;
  return { ratio, changePct, verdict, gsmRange, lossAssumedZero: false };
}
