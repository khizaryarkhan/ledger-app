/**
 * Weights saved while the internet was down. They wait on the device and are sent when it returns (components/loads/waiting-weights.tsx).
 * Only weights wait: saving them twice gives the same result. A start, a drain or a shade check is never repeated by itself, because the
 * first try may have arrived and only its answer been lost.
 */

export type WeighedLine = { itemId: string; picks: { lotId: string; qty: number }[] };
/** `before` is what the server held when this was typed, so another person's later weights are never written over. */
export type Waiting = { batchId: string; lines: WeighedLine[]; before: string; problem?: string };

const KEY = "ledger.weights.waiting";
export const WAITING_CHANGED = "ledger:waiting-weights";

/** Same picks, same text, whatever order they came in. */
export const fingerprint = (lines: { itemId: string; picks: { lotId: string; qty: number }[] }[]) =>
  lines.flatMap(l => l.picks.map(p => `${l.itemId}|${p.lotId}|${Number(p.qty)}`)).sort().join(";");

/** What to do with a waiting entry, given what the server holds now. */
export function decide(w: Waiting, now: { consumed: boolean; saved: string }): "send" | "done" | "used" | "changed" {
  if (now.saved === fingerprint(w.lines)) return "done";
  if (now.consumed) return "used";
  return now.saved === w.before ? "send" : "changed";
}

export const WHY: Record<"used" | "changed", string> = {
  used: "The dyes and chemicals of this batch are already used up.",
  changed: "Someone saved other weights for this batch. Open it and check.",
};

export function readWaiting(store: Pick<Storage, "getItem"> = localStorage): Waiting[] {
  try { const v = JSON.parse(store.getItem(KEY) ?? "[]"); return Array.isArray(v) ? v : []; } catch { return []; }
}
function write(list: Waiting[]) { localStorage.setItem(KEY, JSON.stringify(list)); window.dispatchEvent(new Event(WAITING_CHANGED)); }
/** One entry per batch: the newest weights, still compared with what the server held before the first of them. */
export const withEntry = (list: Waiting[], w: Waiting): Waiting[] => [...list.filter(x => x.batchId !== w.batchId), { ...w, before: list.find(x => x.batchId === w.batchId)?.before ?? w.before }];
export const keepWaiting = (w: Waiting) => write(withEntry(readWaiting(), w));
export const dropWaiting = (batchId: string) => write(readWaiting().filter(x => x.batchId !== batchId));
export const markProblem = (batchId: string, problem: string) => write(readWaiting().map(x => (x.batchId === batchId ? { ...x, problem } : x)));
