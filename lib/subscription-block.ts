/**
 * Is this organisation's subscription hard-blocked (cancelled, never paid, or a
 * manual grant that has expired)?
 *
 * The browser gate (components/subscription-gate.tsx, fed by /api/billing/access)
 * only hides the screens. A blocked organisation could still call the API
 * directly, so requireOrg() asks this question too and refuses CHANGES.
 * Reads stay open so the gate can still load and tell the person why.
 *
 * `past_due` is deliberately NOT blocked (dunning grace). An approved,
 * unexpired temporary-access grant lifts the block, exactly as on screen.
 *
 * Kept out of lib/billing.ts on purpose: that file imports the Stripe client,
 * which every API route would then pull in through requireOrg().
 */
import { db } from "@/db";
import { subscriptions, tempAccessRequests } from "@/db/schema";
import { and, eq, gt } from "drizzle-orm";

const CANCELLED = ["canceled", "cancelled"];
const AWAITING_PAYMENT = ["incomplete", "incomplete_expired"];

export interface SubscriptionFacts {
  status: string | null;
  source: string | null;
  manualExpiresAt: Date | null;
}

/** Pure rule: does the subscription alone call for a block? No row = not blocked (setup/trial). */
export function subscriptionIsBlocked(sub: SubscriptionFacts | null | undefined, now: Date = new Date()): boolean {
  if (!sub) return false;
  if (sub.source === "manual") {
    // No expiry date = an unlimited admin grant.
    return sub.manualExpiresAt ? sub.manualExpiresAt <= now : false;
  }
  const status = sub.status ?? "";
  return CANCELLED.includes(status) || AWAITING_PAYMENT.includes(status);
}

export async function isOrgBlocked(orgId: string): Promise<boolean> {
  const [sub] = await db
    .select({ status: subscriptions.status, source: subscriptions.source, manualExpiresAt: subscriptions.manualExpiresAt })
    .from(subscriptions)
    .where(eq(subscriptions.orgId, orgId))
    .limit(1);
  if (!subscriptionIsBlocked(sub)) return false;

  const [grant] = await db
    .select({ id: tempAccessRequests.id })
    .from(tempAccessRequests)
    .where(and(
      eq(tempAccessRequests.orgId, orgId),
      eq(tempAccessRequests.status, "approved"),
      gt(tempAccessRequests.expiresAt, new Date()),
    ))
    .limit(1);
  return !grant;
}

/** Routes a blocked organisation must still be able to change: paying, signing out. */
export function isBlockExemptPath(appPath: string | null): boolean {
  if (!appPath) return false;
  return appPath.startsWith("/api/billing") || appPath.startsWith("/api/auth");
}
