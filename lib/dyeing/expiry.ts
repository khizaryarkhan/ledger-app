/** Expiry of our own dyes and chemicals (pure). Dates are YYYY-MM-DD strings, compared as written. */

import { addDay } from "@/lib/dyeing/schedule";

export const EXPIRY_SOON_DAYS = 30;

/** The last expiry date that still counts as "soon". */
export function expiryHorizon(today: string): string {
  return addDay(today, EXPIRY_SOON_DAYS);
}

/** A lot is still good on its expiry date itself. No date = nothing to say. */
export function expiryRisk(expiryDate: string | null | undefined, today: string): "expired" | "soon" | null {
  if (!expiryDate) return null;
  if (expiryDate < today) return "expired";
  return expiryDate <= expiryHorizon(today) ? "soon" : null;
}
