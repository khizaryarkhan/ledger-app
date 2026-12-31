import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CHUNKED_QUIET_FAIL_MS, WATCHDOG_MINUTES, staleAction } from "@/lib/batch/stale";

/** Inngest's free plan stops EVERY background job at 50,000 executions a month; a run and each of its steps count. */
const MONTHLY_BUDGET = 20_000;
const EXECUTIONS_PER_RUN = 2; // the run and its one step
const dir = join(process.cwd(), "inngest", "functions");

const matches = (field: string, size: number) => {
  if (field === "*") return size;
  const every = /^\*\/(\d+)$/.exec(field);
  if (every) return Math.ceil(size / Number(every[1]));
  if (/^\d+(,\d+)*$/.test(field)) return field.split(",").length;
  throw new Error(`Teach this test the cron field "${field}"`);
};
/** Runs a month, counting every schedule as daily at least (a weekly one is over-counted, which is the safe side). */
const monthlyRuns = (cron: string) => {
  const [minute, hour] = cron.split(" ");
  return matches(minute, 60) * matches(hour, 24) * 30;
};
const crons = readdirSync(dir).filter((f) => f.endsWith(".ts")).flatMap((f) =>
  [...readFileSync(join(dir, f), "utf8").matchAll(/cron:\s*["'`]([^"'`]+)["'`]/g)].map((m) => ({ file: f, cron: m[1] })));

describe("background job budget", () => {
  it("counts a schedule correctly", () => {
    expect(monthlyRuns("*/2 * * * *")).toBe(21_600);
    expect(monthlyRuns("10 * * * *")).toBe(720);
    expect(monthlyRuns("0 8 * * *")).toBe(30);
  });
  it("keeps all schedules together well inside the free plan", () => {
    expect(crons.length).toBeGreaterThan(10);
    const total = crons.reduce((n, c) => n + monthlyRuns(c.cron) * EXECUTIONS_PER_RUN, 0);
    expect(total).toBeLessThan(MONTHLY_BUDGET);
  });
  it("runs the import watchdog as often as the give-up rule assumes", () => {
    const src = readFileSync(join(dir, "batch.ts"), "utf8");
    expect(src).toContain(`id: "batch-job-watchdog", triggers: [{ cron: "*/${WATCHDOG_MINUTES} * * * *" }]`);
    expect(CHUNKED_QUIET_FAIL_MS).toBeGreaterThan(WATCHDOG_MINUTES * 60_000);
  });
});

describe("a quiet Data Studio job", () => {
  const now = Date.parse("2026-12-31T12:00:00Z");
  const ago = (min: number) => new Date(now - min * 60_000);
  const job = (created: number, lease: number | null) => ({ createdAt: ago(created), leaseUntil: lease === null ? null : ago(lease) });

  it("is left alone while it is working", () => expect(staleAction(job(90, -1), now)).toBe("leave"));
  it("is resumed, not failed, when a long import stalls briefly", () => expect(staleAction(job(90, 5), now)).toBe("nudge"));
  it("is failed once the watchdog has had its chance", () => expect(staleAction(job(25, 25), now)).toBe("fail"));
  it("is failed in the end when it never gets further", () => expect(staleAction(job(25 * 60, 5), now)).toBe("fail"));
  it("keeps the old five-minute rule for jobs that cannot be resumed", () => {
    expect(staleAction(job(3, null), now)).toBe("leave");
    expect(staleAction(job(6, null), now)).toBe("fail");
  });
});
