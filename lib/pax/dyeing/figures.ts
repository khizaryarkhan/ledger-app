/**
 * No figure without a source (pure). Every number a model writes about a report must be in the data it was given. A sentence with one that is
 * not is taken out, because a wrong figure in a sure voice is worse than a shorter answer.
 */

const NUMBER = /\d[\d,]*(?:\.\d+)?/g;
/** The names of the ageing bands ("61-90 days") are names, not figures. */
const BANDS = /\b(?:0|1|31|61|91|121)\s?[-–]\s?(?:30|60|90|120|150)\b|\b(?:90|120)\+/g;
const written = (s: string) => (s.replace(BANDS, " ").match(NUMBER) ?? []) as string[];
const parse = (s: string) => Number(s.replace(/,/g, ""));

/** Every number in the material, once. */
export function numbersIn(text: string): number[] {
  return [...new Set((text.match(NUMBER) ?? []).map(parse).filter(Number.isFinite))];
}

/** Whether `written` is one of the known numbers, or one of them rounded to the decimals it was written with. */
function known(written: string, from: readonly number[]): boolean {
  const n = parse(written), dp = written.split(".")[1]?.length ?? 0, p = 10 ** dp;
  return from.some(v => Math.abs(v - n) < 1e-9 || (dp <= 4 && Math.abs(Math.round((v + Number.EPSILON) * p) / p - n) < 1e-9 && Math.abs(v - n) <= Math.abs(v) * 0.01 + 1e-9));
}
export function unknownFigures(text: string, material: string): string[] {
  const from = numbersIn(material);
  return written(text).filter(w => !known(w.replace(/[,.]$/, ""), from));
}

export const LEFT_OUT = "A sentence was left out here because one of its figures could not be traced to the report.";

export function keepTraceable(text: string, material: string): { text: string; removed: string[] } {
  const from = numbersIn(material), removed: string[] = [];
  const kept = text.split(/(\n+)/).map(line => /^\n+$/.test(line) ? line : line.split(/(?<=[.!?])\s+(?=[A-Z"“(*-])/).filter(s => {
    const bad = written(s).some(w => !known(w.replace(/[,.]$/, ""), from));
    if (bad) removed.push(s.trim());
    return !bad;
  }).join(" ")).join("").replace(/\n{3,}/g, "\n\n").trim();
  if (!removed.length) return { text, removed };
  return { text: [kept || "The figures are in the report above.", LEFT_OUT].join("\n\n"), removed };
}
