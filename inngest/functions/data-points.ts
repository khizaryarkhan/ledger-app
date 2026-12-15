/**
 * One-time re-read of open QuickBooks invoices so their Class / Location / custom-field values can
 * be mapped to reps and regions. Lib: lib/data-points/qbo.ts. Triggered by saving a mapping (or the
 * "Re-read invoices" button) through POST/PUT /api/data-points.
 *
 * One page per step, so a failure retries only that page and the cursor in data_point_settings keeps
 * a finished page from being read twice. One run per organisation at a time.
 */

import { inngest } from "@/lib/inngest";
import { backfillPage, finishBackfill, markBackfillFailed } from "@/lib/data-points/qbo";

const MAX_PAGES = 200; // 100,000 open invoices; a runaway loop must end

export const runDataPointBackfill = inngest.createFunction(
  {
    id: "data-points-backfill",
    retries: 1,
    concurrency: { limit: 1, key: "event.data.orgId" },
    triggers: [{ event: "data-points/backfill" }],
  },
  async ({ event, step }) => {
    const orgId = String(event.data.orgId);
    try {
      let finished = false;
      for (let page = 0; page < MAX_PAGES && !finished; page++) {
        const r = await step.run(`page-${page}`, () => backfillPage(orgId));
        finished = r.done;
      }
      // Running out of pages is a failure to report, not a silent "running" forever.
      if (!finished) throw new Error("Too many open invoices to read in one run. Contact support.");
      await step.run("resolve", () => finishBackfill(orgId));
    } catch (e: any) {
      await step.run("mark-failed", () => markBackfillFailed(orgId, e?.message || "Backfill failed"));
      throw e;
    }
  },
);
