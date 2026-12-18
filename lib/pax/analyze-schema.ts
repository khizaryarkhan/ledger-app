// The definition of one `analyze` lookup, as a strict schema. Pure: no database, no framework.
//
// It is the single description of what a lookup may ask for. The chat tool, the route and a saved
// report all validate against THIS, so a saved report can never hold anything the live tool would
// refuse: unknown keys, an unknown dataset or an out-of-range limit are errors on save and on load.

import { z } from "zod";
import { PAYABLE_GROUPS } from "@/lib/pax/analysis-ap";
import { MAX_LIMIT, PAYMENT_GROUPS, RECEIVABLE_GROUPS } from "@/lib/pax/analysis";
import { MAX_BANDS } from "@/lib/pax/analysis-grid";

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Dates are YYYY-MM-DD.");

/** The definition of one lookup. A saved report stores exactly this and nothing else. */
export const ANALYZE_BODY = z.object({
  dataset: z.enum(["receivables", "payments", "payables", "bank"]),
  groupBy: z.enum([...RECEIVABLE_GROUPS, ...PAYMENT_GROUPS, ...PAYABLE_GROUPS] as [string, ...string[]]).optional(),
  // Receivables only: a second dimension. "age" puts the age bands across (a grid with a Total column and row).
  across: z.literal("age").optional(),
  // Upper edges in days past due, ascending, e.g. [30, 60] -> Current, 1-30, 31-60, Over 60. Needs `across`.
  bands: z.array(z.number().int().min(1).max(3650)).min(1).max(MAX_BANDS)
    .refine((a) => a.every((n, i) => i === 0 || n > a[i - 1]), "bands must be ascending and not repeat.").optional(),
  asOf: date.optional(),
  from: date.optional(),
  to: date.optional(),
  limit: z.number().int().min(1).max(MAX_LIMIT).optional(),
  withRows: z.boolean().optional(),
  filters: z.object({
    stage: z.array(z.string().max(80)).max(20).optional(),
    bucket: z.array(z.string().max(20)).max(6).optional(),
    customer: z.string().max(120).optional(),
    currency: z.string().max(8).optional(),
    escalatedTo: z.string().max(120).optional(),
    minDaysPastDue: z.number().int().min(-3650).max(3650).optional(),
    disputed: z.boolean().optional(),
    type: z.string().max(40).optional(),
    number: z.string().max(60).optional(),
    supplier: z.string().max(120).optional(),
    overdueOnly: z.boolean().optional(),
  }).strict().optional(),
}).strict();

export type AnalyzeBody = z.infer<typeof ANALYZE_BODY>;
