/**
 * What to do with a Data Studio job that has gone quiet. Pure (no db, no clock), so it can be tested.
 *
 * A chunked job (lease set) can be resumed, so it is given up on only when it has made no progress for longer than the
 * watchdog's interval: a long import that stalls for a moment must meet the watchdog before anybody opening the page
 * can fail it. `leaseUntil` moves on with every record, so its age is the time since the last sign of life. The day
 * limit ends a job that keeps being picked up and dying without ever getting further.
 */

/** Minutes between runs of `batch-job-watchdog` (inngest/functions/batch.ts). */
export const WATCHDOG_MINUTES = 15;

const MINUTE = 60_000;
export const LEASE_STALE_MS = 2 * MINUTE;
export const LEGACY_FAIL_AGE_MS = 5 * MINUTE;
export const CHUNKED_QUIET_FAIL_MS = (WATCHDOG_MINUTES + 5) * MINUTE;
export const CHUNKED_MAX_AGE_MS = 24 * 60 * MINUTE;

export type StaleAction = "leave" | "nudge" | "fail";

export function staleAction(job: { leaseUntil: Date | null; createdAt: Date }, now: number): StaleAction {
  const age = now - new Date(job.createdAt).getTime();
  // Legacy whole-job runners never set a lease, so there is nothing to resume: only their age says anything.
  if (job.leaseUntil === null) return age < LEGACY_FAIL_AGE_MS ? "leave" : "fail";
  const quiet = now - new Date(job.leaseUntil).getTime();
  if (quiet <= LEASE_STALE_MS) return "leave";
  return quiet < CHUNKED_QUIET_FAIL_MS && age < CHUNKED_MAX_AGE_MS ? "nudge" : "fail";
}
