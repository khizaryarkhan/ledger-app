/** The Machine Batches list: which tab a batch is in, and the one step offered on its row. Pure. */

export type BatchTab = "open" | "Planned" | "Running" | "Done" | "Cancelled" | "all";
export type BatchStep = { action: "formula" | "start" | "work" | "finish" | "resolve"; label: string };

type Row = { status: string; formula: unknown | null; dyeLotId?: string | null; quality?: string; batchNo?: string | null };

export const inTab = (r: { status: string }, tab: BatchTab) =>
  tab === "all" || (tab === "open" ? r.status === "Planned" || r.status === "Running" : r.status === tab);

/** A batch of a dye lot is worked step by step; any other is finished with one entry. */
export function batchStep(r: Row, rerunNos?: Set<string>): BatchStep | null {
  if (r.status === "Planned") return r.formula ? { action: "start", label: "Start" } : { action: "formula", label: "Choose formula" };
  if (r.status === "Running") return r.dyeLotId ? { action: "work", label: "Continue" } : { action: "finish", label: "Finish" };
  if (r.batchNo && rerunNos?.has(r.batchNo)) return null;   // already being run again
  if (r.status === "Done" && (r.quality === "Failed" || r.quality === "Hold")) return { action: "resolve", label: "Resolve" };
  return null;
}

/**
 * Floor stations, in the order a batch passes them. A batch is at every station that has something to do on it now:
 * a planned one is weighed in the kitchen while the machine waits to start it.
 */
export const STATIONS = ["kitchen", "machine", "shade", "finishing", "inspection"] as const;
export type Station = (typeof STATIONS)[number];
export type StationBatch = { status: string; dyeLotId?: string | null; drainedAt?: unknown; consumed?: boolean; quality?: string; left?: number | null };

export function atStation(b: StationBatch, s: Station): boolean {
  const running = b.status === "Running", inBath = running && !b.drainedAt;
  if (s === "kitchen") return !b.consumed && (b.status === "Planned" || inBath);
  if (s === "machine") return b.status === "Planned" || inBath;          // drained: the machine is free again
  if (s === "shade") return inBath && !!b.dyeLotId;
  if (s === "finishing") return running && !!b.drainedAt;
  // Goods that have already left, or went for a re-dye, are no longer here to be checked.
  return b.status === "Done" && (!b.quality || b.quality === "None" || b.quality === "Hold") && (b.left == null || b.left > 0.01);
}

/** Every word typed must be found somewhere in the record. */
export function matches(q: string, fields: (string | number | null | undefined)[]) {
  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const text = fields.filter(f => f != null).join(" ").toLowerCase();
  return words.every(w => text.includes(w));
}

/** Every ingredient of the formula has a weight. One of five saved is a batch still being weighed. */
export function allWeighed(snapshot: unknown, actuals: unknown): boolean {
  const lines = (snapshot as { lines?: { itemId: string }[] } | null)?.lines ?? [];
  const got = new Set((Array.isArray(actuals) ? actuals as { itemId?: string }[] : []).map(a => a.itemId));
  return lines.length > 0 && lines.every(l => got.has(l.itemId));
}
