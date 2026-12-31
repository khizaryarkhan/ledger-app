/** The datasets of the Planning, Lab, Costing and Dispatch agents (pure). Same rules as catalog.ts: each names the screen it must agree with. */

import { TIME, WHERE, kg, money, n, pct, type Dataset } from "@/lib/pax/dyeing/catalog-parts";

const GOODS = { customer: "Customer", shade: "Colour", colour: "Basic colour", depth: "Depth" };

export const MORE_DATASETS = {
  // ── planning ──
  plan: {
    label: "The dyeing plan", agent: "planning", screen: "/api/production/schedule", time: "due",
    what: "Every batch planned or on a machine now: the same as the Batch Schedule. from and to filter by the PLANNED day.",
    dims: { machine: "Machine", state: "State", customer: "Customer", shade: "Colour", dye_lot: "Dye lot", order: "Order", colour: "Basic colour", depth: "Depth", batch: "Batch", ...TIME },
    measures: {
      batches: n("Batches", "batches", "planned or running"), kg: kg("Weight", "kg", "weight in them"), hours: { label: "Machine hours", kind: "hours", sum: "hours", what: "the machine's hours per batch" },
      no_formula: n("No formula", "noFormula", "planned with no formula chosen"), short: n("Short of chemicals", "short", "not enough dyes or chemicals in stock for it"),
    },
    defaults: ["batches", "kg", "hours"], record: [{ key: "due", label: "Planned for", kind: "date" }, { key: "missing", label: "Missing", kind: "text" }, { key: "wanted", label: "Customer's date", kind: "date" }],
  },
  capacity: {
    label: "Machine load", agent: "planning", screen: "/api/production/schedule", time: "ahead",
    what: "Hours booked against hours available, per machine and day, stoppages and clean-down included: the same as the Batch Schedule. The next 7 days unless dates are given, 31 days at most.",
    dims: { machine: "Machine", ...TIME },
    measures: {
      booked: { label: "Booked hours", kind: "hours", sum: "booked", what: "batches and clean-down" }, available: { label: "Available hours", kind: "hours", sum: "available", what: "working hours less stoppages" },
      free: { label: "Free hours", kind: "hours", sum: "free", what: "available and not booked" }, used_pct: pct("Used %", "bookedOf", "available", "booked / available"), over: n("Over-booked days", "over", "machine days with more booked than available"),
    },
    defaults: ["booked", "available", "free", "used_pct"],
  },
  // ── lab ──
  samples: {
    label: "Open samples", agent: "lab", screen: "/api/customer-stock/samples", time: "now",
    what: "Samples not closed yet, and the stage each is at: to test, ready for a lab dip, lab dip to send, or waiting for the customer.",
    dims: { stage: "Stage", ...GOODS, fabric: "Fabric", overdue: "Past its date" },
    measures: { samples: n("Samples", "samples", "open samples"), dips: n("Lab dips", "dips", "lab dips made for them"), refused: n("Sent back", "refused", "lab dips the customer did not approve") },
    defaults: ["samples"], record: [{ key: "due", label: "Needed by", kind: "date" }, { key: "sent", label: "Lab dip sent", kind: "date" }, { key: "said", label: "Customer said", kind: "text" }],
  },
  lab_dips: {
    label: "Lab dip answers", agent: "lab", screen: "/api/customer-stock/samples", time: "period",
    what: "Lab dips the customer answered in the period: approved, to adjust or rejected. An option left aside because another was chosen is not counted.",
    dims: { ...GOODS, answer: "Answer", reason: "Reason", round: "Round", sample: "Sample", ...TIME },
    measures: {
      answered: n("Answered", "answered", "lab dips with an answer"), approved: n("Approved", "approved", "approved"), adjust: n("To adjust", "adjust", "to adjust"), rejected: n("Rejected", "rejected", "rejected"),
      approved_pct: pct("Approved %", "approved", "answered", "approved / answered"), days: { label: "Days to an answer", kind: "rate", ratio: ["waited", "timed"], what: "average days from sent to answered" },
    },
    defaults: ["answered", "approved", "approved_pct"],
  },
  approvals: {
    label: "Colour approvals", agent: "lab", screen: "/api/customer-stock/colour-approvals", time: "due",
    what: "Colours customers have said yes to, and the formula each uses. from and to filter by the day APPROVED.",
    dims: { ...GOODS, state: "State", fabric: "Fabric", formula: "Formula" }, measures: { approvals: n("Approvals", "approvals", "colour approvals") },
    defaults: ["approvals"], record: [{ key: "on", label: "Approved on", kind: "date" }, { key: "withdrawn", label: "Withdrawn because", kind: "text" }],
  },
  formulas: {
    label: "Formulas", agent: "lab", screen: "/api/production/formulas", time: "now",
    what: "Every formula and version on file, with how often it was used.",
    dims: { state: "Status", customer: "Customer", shade: "Approved for colour", formula: "Formula" }, measures: { formulas: n("Formulas", "formulas", "formulas, each version counted"), used: n("Batches", "used", "batches it was used on") },
    defaults: ["formulas", "used"],
  },
  recipes: {
    label: "What is in a formula", agent: "lab", screen: "/api/production/formulas", time: "now",
    what: "The dyes and chemicals of each formula not retired, one line each. An amount is a percentage of the batch weight or per litre of bath, never a stock quantity.",
    dims: { formula: "Formula", item: "Dye or chemical", step: "Step", shade: "Approved for colour", customer: "Customer", state: "Status" }, measures: { amount: { ...kg("Amount", "amount", "as the formula says it, in the unit shown"), single: true } },
    defaults: ["amount"],
  },
  // ── costing ──
  job_cost: {
    label: "Cost of batches", agent: "costing", screen: "/api/production/batches/x/service-cost", time: "period",
    what: "What each finished batch cost: dyes and chemicals at lot cost plus running the machine. Re-dyes and rework of returned goods are included, and can be told apart by kind.",
    dims: { ...WHERE, kind: "Kind", batch: "Batch", ...TIME },
    measures: {
      total: money("Total cost", "total", "dyes, chemicals and running cost", 2), dye_cost: money("Dyes and chemicals", "dyeCost", "at lot cost", 2), run_cost: money("Running cost", "runCost", "labour, overhead and utilities", 2),
      standard: money("Standard for dyes and chemicals", "standard", "what the formula's quantities would have cost at the prices paid", 2), variance: money("Over standard", "over", "dyes and chemicals: actual minus standard", 2),
      kg_out: kg("Out", "out", "finished weight"), per_kg: { label: "Cost per kg out", kind: "money", ratio: ["total", "costedOut"], what: "total cost / weight of the batches that have a cost" }, batches: n("Batches", "batches", "finished batches"),
    },
    defaults: ["total", "dye_cost", "run_cost", "per_kg"],
  },
  margin: {
    label: "Margin by customer", agent: "costing", screen: "/api/production/margin", time: "period", adminOnly: true,
    what: "What was invoiced on work finished in the period, less credits, less the cost of the part invoiced: the same as Margin.",
    dims: { customer: "Customer" },
    measures: {
      revenue: money("Invoiced", "revenue", "net of tax", 2), credits: money("Credits", "credits", "for process loss", 2), cost: money("Cost of it", "cost", "cost of the work invoiced", 2), margin: money("Margin", "margin", "invoiced - credits - cost", 2),
      margin_pct: pct("Margin %", "margin", "net", "margin / (invoiced - credits)"), unbilled: money("Cost not invoiced yet", "unbilled", "work done and not billed, not in the margin", 2),
    },
    defaults: ["revenue", "cost", "margin", "margin_pct"],
  },
  // ── dispatch ──
  ready: {
    label: "Goods ready to go", agent: "dispatch", screen: "/api/customer-stock/deliveries/available", time: "now",
    what: "Finished goods still here: what may be delivered now, and what is held and why. The same as a new delivery on Customer Deliveries.",
    dims: { state: "State", customer: "Customer", shade: "Colour", order: "Order", dye_lot: "Dye lot", lot: "Lot", batch: "Batch", colour: "Basic colour", depth: "Depth" },
    measures: { ready: kg("Ready", "ready", "may be delivered now"), held: kg("Held back", "held", "finished, but on hold, failed or waiting for its report"), lines: n("Lines", "lines", "one lot out of one batch") },
    defaults: ["ready", "held"], record: [{ key: "finished", label: "Finished", kind: "date" }],
  },
  deliveries: {
    label: "Deliveries", agent: "dispatch", screen: "/api/customer-stock/deliveries", time: "period",
    what: "Deliveries made in the period, and whether they are invoiced.",
    dims: { customer: "Customer", invoiced: "Invoiced", ...TIME }, measures: { deliveries: n("Deliveries", "deliveries", "deliveries made"), kg: kg("Delivered", "kg", "finished weight delivered") },
    defaults: ["deliveries", "kg"],
  },
  on_time: {
    label: "On-time delivery", agent: "dispatch", also: ["planning"], screen: "/api/customer-stock/on-time", time: "due",
    what: "Per dye lot: last delivery on or before its Expected Completion Date. Lots waiting for the customer's lab dip answer are not judged. from and to filter by that expected date.",
    dims: { customer: "Customer", shade: "Colour", result: "Result", month: "Month", week: "Week" },
    measures: { judged: n("Judged", "judged", "on time, late or overdue"), on_time: n("On time", "onTime", "delivered in full by the date"), on_time_pct: pct("On time %", "onTime", "judged", "on time / judged"), lots: n("Dye lots", "lots", "all dye lots, also those not due yet") },
    defaults: ["judged", "on_time", "on_time_pct"], headline: "on_time_pct", record: [{ key: "due", label: "Expected", kind: "date" }, { key: "final", label: "Last delivery", kind: "date" }, { key: "late", label: "Days late", kind: "text" }],
  },
  orders: {
    label: "Customer orders", agent: "dispatch", screen: "/api/customer-stock/orders", time: "due",
    what: "Each colour of each customer order that is not cancelled: ordered, received, in dye lots and delivered, in grey weight. from and to filter by the expected date.",
    dims: { order: "Order", ...GOODS, state: "State" },
    measures: { colours: n("Colours", "colours", "colours on the orders"), ordered: kg("Ordered", "ordered", "on the order"), received: kg("Received", "received", "fabric received"), to_come: kg("Still to come", "toCome", "fabric not received yet"), delivered: kg("Delivered", "delivered", "sent back, as grey weight") },
    defaults: ["ordered", "received", "delivered"], record: [{ key: "due", label: "Expected", kind: "date" }, { key: "next", label: "Next step", kind: "text" }],
  },
} as const satisfies Record<string, Dataset>;
