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

/** Every word typed must be found somewhere in the record. */
export function matches(q: string, fields: (string | number | null | undefined)[]) {
  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const text = fields.filter(f => f != null).join(" ").toLowerCase();
  return words.every(w => text.includes(w));
}
