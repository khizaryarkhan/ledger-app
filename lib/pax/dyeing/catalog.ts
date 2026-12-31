/**
 * What the dye house agents may report (pure, client-safe): each dataset, what it can be split by, what it measures, and how each measure is
 * worked out. This one list feeds the agents' instructions, the check on every request, the engine and the screen, so none can promise
 * something another does not have. A measure is added up or divided by CODE; no model ever does arithmetic.
 */

import { z } from "zod";

export type Kind = "int" | "qty" | "hours" | "percent" | "money" | "rate";
/** `sum` adds a field over the records. `ratio` divides two sums, so an average is never an average of averages. */
export type Measure = { label: string; kind: Kind; sum?: string; ratio?: [string, string]; dp?: number; what: string };
export type Dataset = {
  label: string; agent: AgentId; what: string;
  /** The screen that shows the same figures: whoever may not open it may not ask for them. */
  screen: string;
  time: "period" | "now" | "due";
  dims: Record<string, string>; measures: Record<string, Measure>; defaults: string[];
  /** Extra columns shown when records are listed one by one. */
  record?: { key: string; label: string; kind: "text" | "date" }[];
};
export type AgentId = "planning" | "lab" | "inventory" | "production" | "quality" | "costing" | "dispatch";

const TIME = { day: "Day", week: "Week", month: "Month" };
const WHERE = { machine: "Machine", shade: "Shade", colour: "Colour", depth: "Depth", customer: "Customer", order: "Order", dye_lot: "Dye lot", operator: "Operator", formula: "Formula" };
const n = (label: string, sum: string, what: string): Measure => ({ label, kind: "int", sum, what });
const kg = (label: string, sum: string, what: string): Measure => ({ label, kind: "qty", sum, what });
const pct = (label: string, top: string, bottom: string, what: string): Measure => ({ label, kind: "percent", ratio: [top, bottom], what });
const money = (label: string, sum: string, what: string, dp = 4): Measure => ({ label, kind: "money", sum, dp, what });

export const DATASETS = {
  batches: {
    label: "Finished batches", agent: "production", screen: "/api/production/load-reports", time: "period",
    what: "Machine batches that finished in the period, re-dyes included, customer returns left out: the same as the Batch Reports screen.",
    dims: { ...WHERE, kind: "First time or re-dye", batch: "Batch", ...TIME },
    measures: {
      batches: n("Batches", "batches", "batches finished"), kg_in: kg("In", "in", "weight loaded"), kg_out: kg("Out", "out", "finished weight"),
      loss: kg("Loss", "loss", "in minus out"), loss_pct: pct("Loss %", "loss", "in", "loss / in"),
      hours: { label: "Run hours", kind: "hours", sum: "hours", what: "from start to drain, or to finish" }, per_hour: { label: "Out per hour", kind: "rate", ratio: ["timedOut", "hours"], what: "finished weight of timed batches / their run hours" },
      stopped_hours: { label: "Stopped hours", kind: "hours", sum: "stopped", what: "stoppages of the machine while the batch ran" }, fill_pct: pct("Fill %", "fill", "fillOf", "average of in / the machine's largest batch"),
      dye_cost: money("Dyes and chemicals cost", "dyeCost", "at lot cost, for batches whose chemicals were used up"), run_cost: money("Running cost", "runCost", "machine labour, overhead and utilities"),
      dye_cost_per_unit: { label: "Dyes and chemicals cost per unit out", kind: "money", ratio: ["dyeCost", "costedOut"], what: "over batches whose cost is known" },
    },
    defaults: ["batches", "kg_in", "kg_out", "loss_pct"],
  },
  stoppages: {
    label: "Machine stoppages", agent: "production", screen: "/api/production/downtime", time: "period",
    what: "Recorded stoppages, counting only the hours inside the period.",
    dims: { machine: "Machine", reason: "Reason", planned: "Planned or not", ...TIME },
    measures: { stoppages: n("Stoppages", "stoppages", "stoppages touching the period"), hours: { label: "Hours stopped", kind: "hours", sum: "hours", what: "hours inside the period" } },
    defaults: ["stoppages", "hours"], record: [{ key: "from", label: "From", kind: "text" }, { key: "to", label: "To", kind: "text" }],
  },
  progress: {
    label: "Work in progress", agent: "production", screen: "/api/customer-stock/jobs", time: "now",
    what: "Open dye lots and the stage each is at now: the same as the Job Board.",
    dims: { stage: "Stage", customer: "Customer", shade: "Shade", colour: "Colour", depth: "Depth", machine: "Machine", order: "Order", dye_lot: "Dye lot" },
    measures: { lots: n("Dye lots", "lots", "open dye lots"), kg: kg("Weight", "kg", "weight in them"), delivered: kg("Delivered", "delivered", "already sent"), stopped: n("Held up", "stopped", "dye lots something stops") },
    defaults: ["lots", "kg", "stopped"], record: [{ key: "due", label: "Expected", kind: "date" }, { key: "next", label: "Next step", kind: "text" }, { key: "why", label: "Held up by", kind: "text" }],
  },
  at_risk: {
    label: "Dates at risk", agent: "production", screen: "/api/production/late", time: "due",
    what: "Every open job with a date, played forward on today's plan: the same as Dates at Risk. from and to filter by the DUE date.",
    dims: { status: "Status", customer: "Customer", shade: "Shade", colour: "Colour", depth: "Depth", what: "What it is" },
    measures: { jobs: n("Jobs", "jobs", "open jobs with a date"), kg: kg("Weight", "kg", "weight in them"), late_days: n("Days late", "daysLate", "days past the date, added up") },
    defaults: ["jobs", "kg"], record: [{ key: "due", label: "Due", kind: "date" }, { key: "ready", label: "Will be ready", kind: "date" }, { key: "why", label: "Why", kind: "text" }, { key: "fix", label: "What helps", kind: "text" }],
  },
  consumption: {
    label: "Dye and chemical use", agent: "inventory", screen: "/api/production/batches/x/ingredients", time: "period",
    what: "Per batch and ingredient: what the formula said (standard) against what was issued from stock (actual). Counted on the day it was used up.",
    dims: { item: "Dye or chemical", ...WHERE, batch: "Batch", ...TIME },
    measures: {
      standard: kg("Standard", "standard", "the formula's quantity for that batch"), actual: kg("Actual", "actual", "issued from stock"), added: kg("Added at the bath", "added", "top-ups, part of actual"),
      variance: kg("Variance", "variance", "actual minus standard"), variance_pct: pct("Variance %", "variance", "standard", "variance / standard"),
      cost: money("Actual cost", "cost", "at lot cost"), variance_cost: money("Cost of variance", "varianceCost", "variance at the batch's own unit cost of that ingredient"),
    },
    defaults: ["standard", "actual", "variance", "variance_pct"],
  },
  stock: {
    label: "Dye and chemical stock", agent: "inventory", screen: "/api/inventory/reports", time: "now",
    what: "Our own stocked items now (never customers' goods), against their minimum.",
    dims: { item: "Dye or chemical", level: "Level", category: "Category" },
    measures: {
      items: n("Items", "items", "stocked items"), on_hand: kg("On hand", "onHand", "in open lots"), minimum: kg("Minimum", "minimum", "minimum set on the item"), below: kg("Below minimum by", "below", "minimum minus on hand"),
      expired: kg("Expired", "expired", "on hand in lots past expiry"), expiring: kg("Expires within 30 days", "expiring", "on hand in lots expiring soon"), value: money("Stock value", "value", "at lot cost"),
    },
    defaults: ["on_hand", "minimum", "below", "expired"],
  },
  reorder: {
    label: "What to reorder", agent: "inventory", screen: "/api/inventory/reorder-suggestions", time: "now",
    what: "Items whose stock, plus what is on order, less what is committed, is below the minimum: the same as Reorder.",
    dims: { item: "Dye or chemical", supplier: "Supplier", urgency: "Urgency" },
    measures: {
      items: n("Items", "items", "items to reorder"), available: kg("Available", "available", "on hand + on order - committed"), shortfall: kg("Short by", "shortfall", "minimum minus available"),
      suggested: kg("Order", "suggested", "rounded up to the supplier's minimum order"), est_cost: money("Estimated cost", "estCost", "at the supplier's price, in the supplier's currency"),
    },
    defaults: ["available", "shortfall", "suggested"],
  },
  redyes: {
    label: "Re-dyeing", agent: "quality", screen: "/api/production/load-reports", time: "period",
    what: "Batches dyed again inside the dye house, by the period the re-dye finished. Customer returns are in returns.",
    dims: { ...WHERE, cause: "Cause", batch: "Batch", ...TIME },
    measures: {
      redyes: n("Re-dyes", "redyes", "re-dyed batches"), kg: kg("Weight re-dyed", "redyedIn", "weight loaded again"), first_time: n("First-time batches", "firstTime", "first-time batches finished in the same period"),
      redye_pct: pct("Re-dye %", "redyes", "firstTime", "re-dyes / first-time batches"), cost: money("Cost of re-dyeing", "redyeCost", "dyes, chemicals and running cost of the re-dyed batches", 2),
    },
    defaults: ["redyes", "kg", "redye_pct"],
  },
  rft: {
    label: "Right first time", agent: "quality", screen: "/api/production/load-reports", time: "period",
    what: "First-time batches finished in the period: right = never dyed again and never failed a check. Those on hold are waiting, not judged.",
    dims: { ...WHERE, cause: "Cause of the miss", batch: "Batch", ...TIME },
    measures: {
      judged: n("Judged", "judged", "right + missed"), right: n("Right", "right", "right first time"), missed: n("Missed", "missed", "dyed again or failed a check"), waiting: n("Waiting", "waiting", "on hold"),
      rft_pct: pct("Right first time %", "right", "judged", "right / judged"),
    },
    defaults: ["judged", "right", "missed", "rft_pct"],
  },
  checks: {
    label: "Inspection results", agent: "quality", screen: "/api/production/load-reports", time: "period",
    what: "Every check recorded on a batch in the period, whatever came after it.",
    dims: { check: "Check", result: "Result", machine: "Machine", shade: "Shade", customer: "Customer", operator: "Operator", batch: "Batch", ...TIME },
    measures: { checks: n("Checks", "checks", "checks recorded"), passed: n("Passed", "passed", "Pass"), failed: n("Failed", "failed", "Fail"), held: n("Held", "held", "Hold"), fail_pct: pct("Fail %", "failed", "checks", "failed / checks") },
    defaults: ["checks", "passed", "failed", "held"], record: [{ key: "value", label: "Reading", kind: "text" }],
  },
  returns: {
    label: "Rework of returned goods", agent: "quality", screen: "/api/production/load-reports", time: "period",
    what: "Batches that reworked goods a customer sent back, by whose fault it was.",
    dims: { ...WHERE, fault: "Whose fault", batch: "Batch", ...TIME },
    measures: { batches: n("Rework batches", "batches", "finished in the period"), kg_in: kg("In", "in", "weight loaded"), kg_out: kg("Out", "out", "finished weight"), cost: money("Cost of rework", "cost", "dyes, chemicals and running cost", 2) },
    defaults: ["batches", "kg_in", "kg_out"],
  },
} as const satisfies Record<string, Dataset>;

export type DatasetId = keyof typeof DATASETS;
export const DATASET_IDS = Object.keys(DATASETS) as [DatasetId, ...DatasetId[]];
export const datasetOf = (id: DatasetId): Dataset => DATASETS[id];
export const VIEWS = ["table", "bar", "line", "pie", "kpi"] as const;
export type View = (typeof VIEWS)[number];
export const MAX_ROWS = 100, MAX_DAYS = 731;

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Dates are YYYY-MM-DD.").refine(s => { const t = new Date(`${s}T00:00:00Z`); return !Number.isNaN(+t) && t.toISOString().slice(0, 10) === s; }, "That is not a real date.");
const word = z.string().max(40);

/** One report, as asked for. Strict: a word the catalogue does not have is refused, never ignored. */
export const REPORT_REQUEST = z.object({
  dataset: z.enum(DATASET_IDS),
  groupBy: z.array(word).max(2).optional(),
  measures: z.array(word).min(1).max(8).optional(),
  filters: z.record(word, z.array(z.string().min(1).max(120)).min(1).max(20)).optional(),
  /** The filters that must be the whole name (a click on a row), not part of it. */
  exact: z.array(word).max(12).optional(),
  from: day.optional(), to: day.optional(),
  sort: z.object({ by: word, dir: z.enum(["asc", "desc"]) }).strict().optional(),
  limit: z.number().int().min(1).max(MAX_ROWS).optional(),
  view: z.enum(VIEWS).optional(),
  compare: z.literal("previous").optional(),
}).strict().superRefine((r, ctx) => {
  const d = datasetOf(r.dataset), bad = (m: string) => ctx.addIssue({ code: z.ZodIssueCode.custom, message: m });
  const own = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);
  for (const g of r.groupBy ?? []) if (!own(d.dims, g)) bad(`${d.label} cannot be split by ${g}. It can be split by: ${Object.keys(d.dims).join(", ")}.`);
  if (new Set(r.groupBy ?? []).size !== (r.groupBy ?? []).length) bad("The same split is given twice.");
  for (const m of r.measures ?? []) if (!own(d.measures, m)) bad(`${d.label} has no measure ${m}. It has: ${Object.keys(d.measures).join(", ")}.`);
  for (const f of Object.keys(r.filters ?? {})) if (!own(d.dims, f)) bad(`${d.label} cannot be filtered by ${f}. It can be filtered by: ${Object.keys(d.dims).join(", ")}.`);
  if (r.sort && !own(d.measures, r.sort.by) && !own(d.dims, r.sort.by)) bad(`Cannot sort by ${r.sort.by}.`);
  if (r.from && r.to && r.from > r.to) bad("The first date is after the last.");
  if (r.from && r.to && (Date.parse(r.to) - Date.parse(r.from)) / 86_400_000 > MAX_DAYS) bad("Ask for two years at most.");
  if (r.compare && r.groupBy?.some(isTimeDim)) bad("A split by day, week or month already sets one period beside the next: leave compare out and choose dates that cover both periods.");
  if (r.compare && d.time !== "period") bad(`${d.label} is as it stands now, so there is no earlier period to compare it with.`);
});
export type ReportRequest = z.infer<typeof REPORT_REQUEST>;

export const isTimeDim = (d: string) => d === "day" || d === "week" || d === "month";
export const isMoney = (dataset: DatasetId, m: string) => datasetOf(dataset).measures[m]?.kind === "money";

/** A report in a few words, for its title, a saved report and the audit trail. Never the text of a filter. */
export function describeReport(r: ReportRequest): string {
  const d = datasetOf(r.dataset);
  return `${d.label}${r.groupBy?.length ? ` by ${r.groupBy.map(g => d.dims[g].toLowerCase()).join(" and ")}` : ""}`;
}
