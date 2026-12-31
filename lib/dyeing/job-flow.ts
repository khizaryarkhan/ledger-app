/**
 * The path of a job (pure): where a dye lot stands from goods received to invoiced, what stops it, and the ONE thing to do next.
 * The Job Board, the dye lot page and the dashboard all read this, so no two screens can tell a different story.
 * Nothing here is stored: a stage is worked out from the batches, checks, deliveries and invoices themselves.
 */

import { KG_TOLERANCE, kg2, type LotBatch } from "@/lib/dyeing/dye-lot";

/** Board columns in the order a job moves. "ordered" is fabric a customer order still expects; "waiting" is goods received but not yet in a dye lot. */
export const JOB_STAGES = ["ordered", "waiting", "plan", "planned", "dyeing", "finishing", "check", "ready", "invoice", "closed"] as const;
export type JobStage = (typeof JOB_STAGES)[number];
export const JOB_STAGE_LABELS: Record<JobStage, string> = {
  ordered: "Ordered", waiting: "Received", plan: "To plan", planned: "Ready to dye", dyeing: "Dyeing", finishing: "Finishing",
  check: "To check", ready: "To deliver", invoice: "To invoice", closed: "Closed",
};

export type JobBatch = Omit<LotBatch, "delivered"> & {
  /** Finished kg of this batch still here: what came out, less what was delivered and what went for a re-dye. */
  left: number;
  /** What holds or fails it: the testing report (put right by a re-test) or a check recorded on the batch. */
  heldBy: "report" | "check" | null;
  label: string;
  hasFormula: boolean;
  plannedStart: string | null;
  /** The customer needs a testing report and this finished batch has none. */
  reportMissing: boolean;
};

export type JobFacts = {
  kg: number;
  batches: JobBatch[];
  /** Returned goods not yet in a rework batch, in kg. */
  reworkWaiting: number;
  labDipPending: boolean;
  /** This customer must have a testing report before goods go back. */
  reportRequired: boolean;
  /** Posted deliveries of this job with work still to bill. */
  toInvoice: { id: string; no: string | null }[];
};

export type JobAction = "plan" | "formula" | "start" | "work" | "resolve" | "report" | "deliver" | "invoice" | "rework" | "labdip";
export type JobNext = { action: JobAction; label: string; detail: string; batchId?: string };
export type StepState = "done" | "current" | "stopped" | "todo";
export type JobStep = { key: string; label: string; state: StepState; note: string | null };
export type JobFlow = {
  stage: JobStage;
  next: JobNext | null;
  /** Other things that may be done now, never needed first. */
  also: JobNext[];
  /** What stops the job, in words. */
  stops: string[];
  steps: JobStep[];
};

const partStage = (b: JobBatch): JobStage => {
  if (b.status === "Planned") return "planned";
  if (b.status === "Running") return b.drained ? "finishing" : "dyeing";
  if (b.left <= KG_TOLERANCE) return "invoice";
  if (b.quality === "Hold" || b.quality === "Failed") return "check";
  return b.quality === "Passed" && !b.reportMissing ? "ready" : "check";
};
/** A bad result only matters while goods of that batch are still here; what was re-dyed is judged by the re-dye. */
const isStopped = (b: JobBatch) => (b.quality === "Hold" || b.quality === "Failed") && !(b.status === "Done" && b.left <= KG_TOLERANCE);
const at = (s: JobStage) => JOB_STAGES.indexOf(s);
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function jobFlow(f: JobFacts): JobFlow {
  const parts = f.batches.filter(b => b.status !== "Cancelled");
  const first = parts.filter(b => !b.rerunOfId && !b.fromReturn);
  const unplanned = kg2(f.kg - first.reduce((s, b) => s + b.qty, 0));
  const reworkWaits = f.reworkWaiting > KG_TOLERANCE;
  const billing = f.toInvoice.length > 0;

  let stage: JobStage;
  if (unplanned > KG_TOLERANCE || reworkWaits) stage = "plan";
  else {
    stage = parts.map(partStage).reduce<JobStage>((low, s) => (at(s) < at(low) ? s : low), "invoice");
    if (stage === "invoice" && !billing) stage = "closed";
  }

  const stopped = parts.filter(isStopped);
  const inStage = parts.filter(b => partStage(b) === stage);
  const stops: string[] = stopped.map(b => `${b.label} ${b.quality === "Hold" ? "is on hold" : "failed a check"}.`);
  // The dip only stops dyeing; once every batch has started it no longer matters.
  const dipStops = f.labDipPending && at(stage) <= at("planned");
  if (dipStops) stops.push("The lab dip is not approved yet, so dyeing cannot start.");

  const next = nextStep();
  // Goods that are ready never wait for the rest of the job: a rework or another batch may take days.
  const ready = kg2(parts.filter(b => partStage(b) === "ready").reduce((s, b) => s + b.left, 0));
  const also: JobNext[] = [
    ...(next?.action === "report" && stopped.length ? [{ action: "resolve" as const, batchId: stopped[0].id, label: `Re-dye ${stopped[0].label}`, detail: "Opens the batch, where a re-dye is planned." }] : []),
    ...(next && next.action !== "deliver" && ready > KG_TOLERANCE ? [{ action: "deliver" as const, label: `Deliver the ${ready} kg that is ready`, detail: "The rest of the job can follow." }]
      : stage === "check" && next?.action === "report" && !stopped.length && !f.reportRequired ? [{ action: "deliver" as const, label: "Deliver without a report", detail: "This customer does not need one." }] : []),
    ...(billing && stage !== "invoice" ? [invoiceStep()] : []),
  ];

  function invoiceStep(): JobNext {
    return { action: "invoice", label: "Create the invoice", detail: `Delivered and not billed: ${f.toInvoice.map(d => d.no ?? "a delivery").join(", ")}.` };
  }
  function nextStep(): JobNext | null {
    // A stopped batch comes first whatever else is moving: nothing after it can be trusted until someone decides.
    // While the bath is still full, the shade is put right on the batch itself.
    if (stopped[0]?.status === "Running") return { action: "work", batchId: stopped[0].id, label: `Recheck the colour of ${stopped[0].label}`, detail: "It is held in the bath: top up and check again, or reject it." };
    const other = stopped.find(b => b.heldBy !== "report");
    if (stopped.length && !other) return { action: "report", label: "Record a re-test", detail: "The testing report did not pass. Test again, or re-dye the batch." };
    if (other) return { action: "resolve", batchId: other.id, label: `Decide on ${other.label}`, detail: "Release it with a passing check, or re-dye it." };
    if (reworkWaits) return { action: "rework", label: "Plan the rework", detail: `${kg2(f.reworkWaiting)} kg came back and is not in a batch.` };
    if (stage === "plan") return { action: "plan", label: "Plan the batches", detail: `${unplanned} kg has no machine yet.` };
    if (stage === "planned") {
      if (dipStops) return { action: "labdip", label: "Approve the lab dip", detail: "Dyeing cannot start until the customer approves it." };
      const bare = inStage.find(b => !b.hasFormula);
      if (bare) return { action: "formula", batchId: bare.id, label: `Choose the formula for ${bare.label}`, detail: "Without it, dyes and chemicals are not weighed out or costed." };
      const b = [...inStage].sort((x, y) => (x.plannedStart ?? "9999").localeCompare(y.plannedStart ?? "9999"))[0];
      return { action: "start", batchId: b.id, label: `Start ${b.label}`, detail: "Checks the lab dip, chemicals and the machine first." };
    }
    if (stage === "dyeing") return { action: "work", batchId: inStage[0].id, label: `Check the colour of ${inStage[0].label}`, detail: "Check the colour in the bath, record any top-up, then drain." };
    if (stage === "finishing") return { action: "work", batchId: inStage[0].id, label: `Finish ${inStage[0].label}`, detail: "Record each finishing step; the last one weighs the goods." };
    if (stage === "check") return { action: "report", label: "Record the testing report", detail: f.reportRequired ? "This customer needs it before delivery." : "Finished, and nobody has passed it yet." };
    if (stage === "ready") return { action: "deliver", label: "Deliver to the customer", detail: "Makes the delivery challan." };
    if (stage === "invoice") return invoiceStep();
    return null;
  }

  return { stage, next, also, stops, steps: rail() };

  function rail(): JobStep[] {
    const n = parts.length;
    const past = (s: JobStage) => parts.filter(b => at(partStage(b)) > at(s)).length;
    const of = (done: number) => (n > 1 && done > 0 && done < n ? `${done} of ${n} batches` : null);
    const ORDER: { key: string; label: string; stages: JobStage[]; note: string | null }[] = [
      { key: "receive", label: "Received", stages: [], note: `${kg2(f.kg)} kg` },
      { key: "plan", label: "Planned", stages: ["plan"], note: n ? plural(n, "batch", "batches") : null },
      { key: "dye", label: "Dyed", stages: ["planned", "dyeing"], note: of(past("dyeing")) },
      { key: "finish", label: "Finished", stages: ["finishing"], note: of(past("finishing")) },
      { key: "check", label: "Checked", stages: ["check"], note: of(past("check")) },
      { key: "deliver", label: "Delivered", stages: ["ready"], note: null },
      { key: "invoice", label: "Invoiced", stages: ["invoice"], note: null },
    ];
    const current = ORDER.findIndex(s => s.stages.includes(stage));
    return ORDER.map((s, i) => ({
      key: s.key, label: s.label, note: s.note,
      state: stage === "closed" || i < current ? "done" : i > current ? "todo" : stopped.length || (s.key === "dye" && dipStops) ? "stopped" : "current",
    }));
  }
}

/** Late and near jobs first, then by date; a job with no date goes last. */
export function byUrgency<T extends { expectedDate: string | null }>(jobs: T[]): T[] {
  return [...jobs].sort((a, b) => (a.expectedDate ?? "9999").localeCompare(b.expectedDate ?? "9999"));
}
