/** The parts a dataset is described with (pure): types and short ways to write a measure. */

export type Kind = "int" | "qty" | "hours" | "percent" | "money" | "rate";
/** `sum` adds a field over the records. `ratio` divides two sums, so an average is never an average of averages. */
export type Measure = { label: string; kind: Kind; sum?: string; ratio?: [string, string]; dp?: number; what: string; /** Means something for one record only: never added up. */ single?: boolean };
export type Dataset = {
  label: string; agent: AgentId; what: string;
  /** The screen that shows the same figures: whoever may not open it may not ask for them. */
  screen: string;
  /** period: what happened in it. now: as things stand. due: as things stand, from and to filter by a date of the record. ahead: a stretch from today on. */
  time: "period" | "now" | "due" | "ahead";
  /** Other agents that may read it too. */
  also?: AgentId[];
  /** The screen is an admin's alone. */
  adminOnly?: boolean;
  dims: Record<string, string>; measures: Record<string, Measure>; defaults: string[];
  /** The figure a chart opens on, where that is not the first one: a rate, not the count it is worked out from. */
  headline?: string;
  /** Extra columns shown when records are listed one by one. */
  record?: { key: string; label: string; kind: "text" | "date" }[];
};
export type AgentId = "planning" | "lab" | "inventory" | "production" | "quality" | "costing" | "dispatch";

export const TIME = { day: "Day", week: "Week", month: "Month" };
export const WHERE = { machine: "Machine", shade: "Colour", colour: "Basic colour", depth: "Depth", customer: "Customer", order: "Order", dye_lot: "Dye lot", operator: "Operator", formula: "Formula" };
export const n = (label: string, sum: string, what: string): Measure => ({ label, kind: "int", sum, what });
export const kg = (label: string, sum: string, what: string): Measure => ({ label, kind: "qty", sum, what });
export const pct = (label: string, top: string, bottom: string, what: string): Measure => ({ label, kind: "percent", ratio: [top, bottom], what });
export const money = (label: string, sum: string, what: string, dp = 4): Measure => ({ label, kind: "money", sum, dp, what });
