/**
 * Loss claims: the pure rules. Client-safe, no db, no ledger. Industry-neutral (compensation owed to a customer when the process loss on
 * their goods goes above the tolerance agreed with them).
 *
 *  - A claim is about ONE customer lot and only a loss ABOVE the tolerance can be claimed (an `abnormal` verdict, with the quantity over).
 *  - The stored statuses are Open, Agreed (an amount is agreed), Waived (the customer accepts the loss: nothing is credited) and Withdrawn
 *    (raised by mistake; frees the lot to be claimed again). "Credited" is DERIVED from a credit note being linked, never stored, so
 *    deleting that credit note puts the claim back as Agreed with no other change.
 *  - Once credited a claim cannot be changed: the credit note is the record, and it must be deleted first.
 *  - A claim never posts by itself. Money moves only when an admin issues the credit note.
 */

export const CLAIM_STATUSES = ["Open", "Agreed", "Waived", "Withdrawn"] as const;
export type ClaimStatus = (typeof CLAIM_STATUSES)[number];
export const isClaimStatus = (v: unknown): v is ClaimStatus => CLAIM_STATUSES.includes(v as ClaimStatus);
/** What a person sees: stored status, except a credited claim reads Credited. */
export type ClaimView = ClaimStatus | "Credited";
export const claimView = (stored: string, credited: boolean): ClaimView => (credited ? "Credited" : (stored as ClaimStatus));

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
export const MAX_CLAIM_AMOUNT = 1e12;

/** Why a claim cannot be raised for this lot's loss, or null. Only a loss above tolerance, on a customer's lot, can be claimed. */
export function raiseError(l: { ownerPartyId: string | null; verdict: string; abnormalQty: number; tolerancePct: number | null }): string | null {
  if (!l.ownerPartyId) return "Only a customer's goods can be claimed for. This lot is your own stock.";
  if (l.tolerancePct == null) return "No loss tolerance applies to this customer, so no loss counts as above it. Set one under Loss tolerance first.";
  if (l.verdict !== "abnormal" || !(l.abnormalQty > 0)) return "The loss on this lot is within the tolerance, so there is nothing to claim.";
  return null;
}

/** Why this amount cannot be agreed, or null. An agreed claim needs an amount above zero. */
export function amountError(amount: unknown): string | null {
  if (!(typeof amount === "number" && Number.isFinite(amount) && amount > 0 && amount <= MAX_CLAIM_AMOUNT)) return "Enter the agreed amount (more than zero).";
  return null;
}
export const amountOf = (v: unknown): number | null => (v === null || v === undefined || v === "" ? null : round2(Number(v)));

/** Whether a stored status may move to another, and why not. A credited claim is frozen: delete its credit note first. */
export function transitionError(from: string, to: string, credited: boolean, amount: number | null): string | null {
  if (credited) return "A credit note has been issued for this claim. Delete it first to change the claim.";
  if (!isClaimStatus(to)) return "Choose Open, Agreed, Waived or Withdrawn.";
  if (from === to) return null;
  if (from === "Withdrawn") return "A withdrawn claim is closed. Raise a new one for the lot instead.";
  if (to === "Agreed" && amountError(amount)) return "Enter the agreed amount before marking the claim Agreed.";
  return null;
}

/** The credit note's line for an agreed claim: one service line for the agreed amount, naming what it is for. */
export function creditLine(c: { claimNo: string | null; lotNo: string | null; sourceLotNo: string | null; abnormalQty: number; uom: string | null; amount: number }) {
  const lot = `${c.sourceLotNo ? `${c.sourceLotNo} / ` : ""}${c.lotNo ?? ""}`.trim();
  const qty = `${Math.round(c.abnormalQty * 1e6) / 1e6}${c.uom ? ` ${c.uom}` : ""}`;
  return { description: `Process loss claim ${c.claimNo ?? ""}: ${qty} above tolerance, lot ${lot}`.replace(/\s+/g, " ").replace("claim :", "claim:").trim(), amount: round2(c.amount) };
}

/** What changed since a claim was raised: later loads can change a lot's loss. Shown beside the claim, never applied to it. */
export function drift(claimed: { abnormalQty: number }, now: { abnormalQty: number } | null): "same" | "more" | "less" | "none" {
  if (!now) return "none";
  const d = Math.round((now.abnormalQty - claimed.abnormalQty) * 1e6) / 1e6;
  return d > 1e-6 ? "more" : d < -1e-6 ? "less" : "same";
}
