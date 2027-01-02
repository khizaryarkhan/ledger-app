/** The tab a record is in, and the one step offered on its row, for the formula, rework and claim lists. Pure. */

// ── formulas ──

export type FormulaTab = "all" | "Draft" | "Trial" | "Approved" | "Retired";
export type FormulaStep = { action: "trials" | "approve"; label: string };

/** A formula typed in is only to be approved. One that had lab dips recorded on it waits for the customer; what they rejected is changed first. */
export function formulaStep(r: { status: string; latestTrial: string | null }): FormulaStep | null {
  if (r.status !== "Draft" && r.status !== "Trial") return null;
  if (!r.latestTrial) return { action: "approve", label: "Approve" };
  if (r.latestTrial === "Pending") return { action: "trials", label: "Record answer" };
  if (r.latestTrial === "Approved") return { action: "approve", label: "Approve" };
  return { action: "trials", label: "See what was wrong" };
}

// ── rework returns ──

export type ReworkTab = "all" | "plan" | "work" | "done" | "void";

/** Goods still waiting for a batch come before anything already on a machine. */
export function reworkTab(l: { returnStatus: string; pending: number; batches: { status: string }[] }): Exclude<ReworkTab, "all"> {
  if (l.returnStatus === "Void") return "void";
  if (l.pending > 0) return "plan";
  return l.batches.some(b => b.status === "Planned" || b.status === "Running") ? "work" : "done";
}

// ── loss claims ──

export type ClaimTab = "all" | "Open" | "Agreed" | "settled";
export const claimTab = (status: string): Exclude<ClaimTab, "all"> => (status === "Open" || status === "Agreed" ? status : "settled");
export const claimStep = (status: string): string | null => (status === "Open" ? "Agree amount" : status === "Agreed" ? "Issue credit note" : null);
