/**
 * My Work (pure): every open thing in the dye house, given to the person whose job it is, most urgent first. Built from the same
 * job flow, station and dashboard rules as the screens behind it, so a list never says something its screen does not.
 */

import { atStation, type StationBatch } from "@/lib/dyeing/batch-list";
import { dueState } from "@/lib/dyeing/job-card";
import type { JobFlow, JobNext } from "@/lib/dyeing/job-flow";
import { LAB_NEED_TEXT } from "@/lib/dyeing/approval-gate";
import type { WaitingForLab } from "@/lib/dyeing/waiting-groups";
import { REPLY_WITHIN_HOURS, type OpenThread } from "@/lib/dyeing/customer-messages";
import type { SampleStage } from "@/lib/dyeing/samples";
import { asJobs, type Held, type WorkRole } from "@/lib/dyeing/work-roles";

/** The plain colour and depth of the shade, for the dot beside it. */
export type Tone = { colour?: string | null; depth?: string | null };
export type WorkJob = Tone & { id: string; dyeLotNo: string; partyId: string; partyName: string; shade: string; kg: number; expectedDate: string | null; labDipPending: boolean; flow: JobFlow; toInvoice: { id: string }[] };
export type WorkBatch = StationBatch & Tone & {
  id: string; batchNo: string | null; dyeLotNo?: string | null; machine: string; plannedQty: number; plannedStart: string | null; ownerName: string | null;
  shade?: string | null; promisedDate?: string | null; formula: unknown | null; weighed?: boolean;
};
export type WorkOrder = Tone & { id: string; orderId: string; orderNo: string; customerRef: string | null; partyId: string; partyName: string; shadeId?: string; shade: string; toCome: number; expectedDate: string | null; labDip: string | null };
/** Received goods with no dye lot yet, one group per customer and shade. `lineIds` finds them again on the screen that makes the lot. */
export type WorkGroup = Tone & { key: string; partyName: string; shade: string | null; kg: number; expectedDate: string | null; lab?: WaitingForLab | null };
export type WorkSample = { id: string; sampleNo: string; partyId: string; partyName: string; shadeId: string | null; colour: string; answered: number; sentOn: string | null; stage: SampleStage; statedFabric: string | null; fabric: string | null; neededBy: string | null; tone?: Tone | null; rush?: boolean; tests?: number; testsLeft?: string[]; customerSaid?: { text: string } | null };
export type WorkFacts = {
  today: string; jobs: WorkJob[]; ordered: WorkOrder[]; waiting: WorkGroup[]; batches: WorkBatch[]; samples: WorkSample[];
  shortages: { itemId: string; name: string; uom: string | null; short: number; batches: string[]; supplierId: string | null; supplier: string | null }[];
  expiring: { lotId: string; name: string; lotNo: string | null; risk: string; expiryDate: string }[];
  overDays: { machine: string; day: string }[];
  runningLong: { id: string; batchNo: string | null; machine: string; hours: number; expected: number }[];
  toInvoice: { id: string; deliveryNo: string | null; customer: string; partyId: string; date: string; qty: number }[];
  readyLoose: { key: string; customer: string; batchNo: string | null; item: string; qty: number }[];
  messages: OpenThread[];
};

/** What each job's list is made from. Someone held to their job, or jobs, is sent only this, so nobody else's work leaves the server. */
type FactList = Exclude<keyof WorkFacts, "today">;
const FACTS: Record<Exclude<WorkRole, "manager">, readonly FactList[]> = {
  store: ["ordered", "expiring"], planner: ["jobs", "waiting", "batches", "messages"], lab: ["samples", "ordered", "waiting", "jobs", "messages"], buyer: ["shortages"],
  kitchen: ["batches"], machine: ["batches"], dyemaster: ["batches"], finishing: ["batches"], quality: ["jobs", "batches"], dispatch: ["jobs", "readyLoose"], accounts: ["toInvoice"],
};
export function factsFor<T extends Partial<Record<FactList, unknown[]>>>(facts: T, job: Held): T {
  const jobs = asJobs(job);
  if (!jobs || jobs.includes("manager")) return facts;
  const needed = new Set<string>(jobs.flatMap(j => FACTS[j as keyof typeof FACTS]));
  return Object.fromEntries(Object.entries(facts).map(([k, v]) => [k, Array.isArray(v) && !needed.has(k) ? [] : v])) as T;
}

export type WorkAct =
  | { kind: "job"; job: WorkJob; next: JobNext }
  | { kind: "receive" | "labdip"; order: WorkOrder }
  | { kind: "lot"; group: string }
  | { kind: "start" | "work"; batchId: string }
  | { kind: "invoice"; deliveryIds: string[] }
  | { kind: "messages"; partyId: string; orderId: string | null }
  | { kind: "go"; href: string };
export type WorkTask = {
  key: string; role: WorkRole; title: string; detail: string;
  /** The day it is needed by. `state` says what that means today; a stopped job is always first. */
  date: string | null; state: "stopped" | "late" | "soon" | "ok" | "none"; button: string; act: WorkAct; tone?: Tone | null;
};

/** A customer silent this long is somebody's to call. */
const LONG_WAIT_DAYS = 7;
const daysBetween = (from: string, to: string) => Math.round((Date.UTC(+to.slice(0, 4), +to.slice(5, 7) - 1, +to.slice(8, 10)) - Date.UTC(+from.slice(0, 4), +from.slice(5, 7) - 1, +from.slice(8, 10))) / 86400000);
const kg = (n: number) => `${Math.round(n * 100) / 100} kg`;
const RANK: Record<WorkTask["state"], number> = { stopped: 0, late: 1, soon: 2, ok: 3, none: 4 };
const station = (s: string, b: WorkBatch) => `/supply-chain/station?station=${s}&find=${encodeURIComponent(b.batchNo ?? "")}`;

const toneOf = (x: Tone): Tone | null => (x.colour ? { colour: x.colour, depth: x.depth } : null);

export function workTasks(f: WorkFacts): WorkTask[] {
  const out: WorkTask[] = [];
  let tone: Tone | null = null;   // of the thing being listed now
  const add = (role: WorkRole, key: string, date: string | null, title: string, detail: string, button: string, act: WorkAct, state?: WorkTask["state"]) =>
    out.push({ role, key: `${role}:${key}`, date, title, detail, button, act, tone, state: state ?? dueState(date, f.today) });

  for (const s of f.samples) {
    tone = s.tone ?? null;
    // Asked for in a hurry: it comes before what is merely due, and says so.
    const at = s.rush && dueState(s.neededBy, f.today) !== "late" ? "soon" as const : undefined, rush = s.rush ? "Rush. " : "";
    const title = `${s.sampleNo} · ${s.colour} for ${s.partyName}`, href = `/supply-chain/samples?open=${s.id}`;
    const left = s.tests && s.testsLeft?.length ? `Still to test: ${s.testsLeft.join(", ")}.` : "";
    if (s.stage === "test" && s.tests) add("lab", `sample:${s.id}`, s.neededBy, title, rush + (left || "Tested. Say which fabric it is."), left ? "Record the other tests" : "Choose the fabric", { kind: "go", href: `${href}&test=1` }, at);
    else if (left) add("lab", `tests:${s.id}`, s.neededBy, title, rush + left, "Record the other tests", { kind: "go", href: `${href}&test=1` }, at);
    if (s.stage === "test" && !s.tests) add("lab", `sample:${s.id}`, s.neededBy, title, rush + (s.fabric ? `Received as ${s.fabric}. Not tested yet.` : s.statedFabric ? `Their paper says "${s.statedFabric}". Not tested yet.` : "The fabric is not known yet."), "Test the fabric", { kind: "go", href: `${href}&test=1` }, at);
    if (s.stage === "report") add("lab", `sample:${s.id}`, s.neededBy, title, `${rush}Tested. Send the customer the results, then close it.`, "Send the results", { kind: "go", href }, at);
    if (s.stage === "formula") add("lab", `sample:${s.id}`, s.neededBy, title, `${rush}${s.fabric ? `${s.fabric}. ` : ""}${s.answered ? "The customer said no to the last lab dip. Dye the next one." : "Dye a lab dip for the customer."}`, "Record a lab dip", { kind: "go", href }, at);
    if (s.stage === "send") add("lab", `sample:${s.id}`, s.neededBy, title, `${rush}The lab dip is dyed. Send it to the customer.`, "Send it", { kind: "go", href }, at);
    if (s.stage === "answer" && s.customerSaid) add("lab", `sample:${s.id}`, s.neededBy, title, `${s.customerSaid.text} on their page. Check it and record it.`, "Record the answer", { kind: "go", href }, "soon");
    else if (s.stage === "answer") {
      const days = daysBetween(s.sentOn ?? f.today, f.today), since = `Sent ${days < 1 ? "today" : days === 1 ? "yesterday" : `${days} days ago`}. The customer has not answered.`;
      add("lab", `sample:${s.id}`, s.neededBy, title, since, "Record the answer", { kind: "go", href });
      if (days > LONG_WAIT_DAYS) add("manager", `answer:${s.id}`, s.neededBy, title, since, "Open", { kind: "go", href }, "soon");
    }
  }
  for (const o of f.ordered) {
    tone = toneOf(o);
    const ref = o.customerRef ?? o.orderNo;
    add("store", `order:${o.id}`, o.expectedDate, `${o.shade} for ${o.partyName}`, `Order ${ref}: ${kg(o.toCome)} still to come.`, "Receive", { kind: "receive", order: o });
    // While a sample of the same shade is with the lab, that sample is the one line for it.
    const withLab = f.samples.some(s => s.partyId === o.partyId && !!s.shadeId && s.shadeId === o.shadeId && ["test", "formula", "send", "answer"].includes(s.stage));
    if (o.labDip === "pending" && !withLab) add("lab", `dip:${o.id}`, o.expectedDate, `${o.shade} for ${o.partyName}`, `Order ${ref}: the customer has not approved the lab dip. The fabric has not arrived yet.`, "Record approval", { kind: "labdip", order: o });
  }
  for (const g of f.waiting) {
    tone = toneOf(g);
    add("planner", `lot:${g.key}`, g.expectedDate, `${g.shade ?? "No colour given"} for ${g.partyName}`, `${kg(g.kg)} received and not in a dye lot.${g.lab ? ` ${LAB_NEED_TEXT[g.lab.need]}` : ""}`, "Make the dye lot", { kind: "lot", group: g.key });
    // Bulk fabric that is already here holds up a delivery. A sample of the same shade already with the lab is its one line there.
    const x = g.lab;
    if (!x || (x.need === "no_approval" && f.samples.some(s => s.partyId === x.partyId && !!s.shadeId && s.shadeId === x.shadeId && ["test", "formula", "send", "answer"].includes(s.stage)))) continue;
    const title = `${g.shade ?? "No colour given"} for ${g.partyName}`, said = `${x.itemName}, already received. ${LAB_NEED_TEXT[x.need]}${x.note ? ` "${x.note}"` : ""}`;
    if (x.need === "looks_different") add("lab", `fabric:${x.lotId}`, g.expectedDate, title, said, "Test the fabric", { kind: "go", href: `/supply-chain/customer-stock?test=${x.lotId}` });
    else add("lab", `fabric:${x.lotId}`, g.expectedDate, title, said, "Take a cutting", { kind: "go", href: `/supply-chain/samples?new=1&party=${x.partyId}&shade=${x.shadeId ?? ""}&fabric=${x.itemId}` });
  }

  for (const j of f.jobs) {
    tone = toneOf(j);
    const name = `${j.dyeLotNo} · ${j.shade}`, n = j.flow.next;
    const job = (role: WorkRole, next: JobNext, state?: WorkTask["state"]) =>
      add(role, `job:${j.id}:${next.action}`, j.expectedDate, name, `${j.partyName}, ${kg(j.kg)}. ${next.detail}`, next.label, { kind: "job", job: j, next }, state);
    const stopped = j.flow.stops.length ? "stopped" as const : undefined;
    if (j.labDipPending && !["finishing", "check", "ready", "invoice", "closed", "dyeing"].includes(j.flow.stage)) {
      job("lab", { action: "labdip", label: "Record the answer", detail: "The customer has not approved the lab dip, so dyeing cannot start." }, j.flow.stage === "planned" ? "stopped" : undefined);
    }
    if (n && ["plan", "formula", "rework"].includes(n.action)) job("planner", n);
    if (n && ["report", "resolve"].includes(n.action)) job("quality", n, stopped);
    for (const x of [n, ...j.flow.also]) if (x?.action === "deliver") job("dispatch", x);
    // Someone has to know a job is stopped or late even when the next step is another person's.
    if (stopped) add("manager", `stop:${j.id}`, j.expectedDate, name, `${j.partyName}. ${j.flow.stops.join(" ")}`, "Open", { kind: "go", href: `/supply-chain/dye-lots/${j.id}` }, "stopped");
    else if (dueState(j.expectedDate, f.today) === "late" && !["invoice", "closed"].includes(j.flow.stage)) {
      add("manager", `late:${j.id}`, j.expectedDate, name, `${j.partyName}, ${kg(j.kg)}. ${n ? `Next: ${n.label}.` : ""}`, "Open", { kind: "go", href: `/supply-chain/dye-lots/${j.id}` });
    }
  }

  for (const b of f.batches) {
    tone = toneOf(b);
    const name = `${b.batchNo ?? "Batch"}${b.dyeLotNo ? ` · ${b.dyeLotNo}` : ""}${b.shade ? ` · ${b.shade}` : ""}`;
    const who = `${b.ownerName ?? "Our own stock"}, ${kg(b.plannedQty)} on ${b.machine}.`;
    if (atStation(b, "kitchen") && b.formula && !b.weighed) add("kitchen", b.id, b.plannedStart, name, who, "Weigh", { kind: "go", href: station("kitchen", b) }, b.status === "Running" ? "late" : undefined);
    if (b.status === "Planned") {
      if (!b.formula && !b.dyeLotId) add("planner", `formula:${b.id}`, b.plannedStart, name, `${who} No formula chosen.`, "Choose the formula", { kind: "go", href: "/supply-chain/loads" });
      if (!b.plannedStart) add("planner", `day:${b.id}`, b.promisedDate ?? null, name, `${who} No day set.`, "Set the day", { kind: "go", href: "/supply-chain/schedule" });
      else if (b.plannedStart < f.today) add("planner", `missed:${b.id}`, b.plannedStart, name, `${who} Its planned day has passed.`, "Plan again", { kind: "go", href: "/supply-chain/schedule" });
      add("machine", b.id, b.plannedStart, name, `${who} ${b.formula ? (b.weighed ? "Weighed." : "Not weighed yet.") : "No formula yet."}`, "Start", { kind: "start", batchId: b.id });
    }
    if (b.status === "Running" && !b.dyeLotId) add("machine", b.id, b.promisedDate ?? null, name, `${who} Running.`, "Finish", { kind: "go", href: station("machine", b) });
    if (atStation(b, "shade")) add("dyemaster", b.id, b.promisedDate ?? null, name, `${who} In the bath: check the colour, then drain.`, "Check the colour", { kind: "work", batchId: b.id }, b.quality === "Hold" || b.quality === "Failed" ? "stopped" : undefined);
    if (atStation(b, "finishing")) add("finishing", b.id, b.promisedDate ?? null, name, `${who} Drained: record the finishing steps.`, "Record steps", { kind: "work", batchId: b.id });
    // A dye lot is checked once for all its batches, through its testing report (above).
    if (atStation(b, "inspection") && !b.dyeLotId) add("quality", b.id, b.promisedDate ?? null, name, `${who} Finished and not checked.`, "Check", { kind: "go", href: station("inspection", b) }, b.quality === "Hold" ? "stopped" : undefined);
  }

  tone = null;
  // One order per supplier, with everything short on it.
  const orderFrom = new Map<string, WorkFacts["shortages"]>();
  for (const s of f.shortages) orderFrom.set(s.supplierId ?? s.itemId, [...(orderFrom.get(s.supplierId ?? s.itemId) ?? []), s]);
  for (const [key, ss] of orderFrom) {
    const items = ss.map(s => `${s.itemId}:${Math.ceil(s.short)}`).join(","), batches = [...new Set(ss.flatMap(s => s.batches))];
    add("buyer", key, null, ss[0].supplier ? `Order from ${ss[0].supplier}` : `Find a supplier for ${ss[0].name}`,
      `Short for ${batches.join(", ") || "planned batches"} in the next 7 days: ${ss.map(s => `${s.name} ${Math.round(s.short * 1000) / 1000} ${s.uom ?? ""}`.trim()).join(", ")}.`, "Order",
      { kind: "go", href: `/accounting/new/PurchaseOrder?${ss[0].supplierId ? `party=${ss[0].supplierId}&` : ""}items=${items}` }, "late");
  }
  for (const x of f.expiring) add("store", `expiry:${x.lotId}`, x.expiryDate, `${x.name}, lot ${x.lotNo ?? ""}`, x.risk === "expired" ? "This lot has expired and is still in stock." : "This lot expires soon: use it first.", "Open", { kind: "go", href: "/supply-chain/adjustments" });
  for (const r of f.readyLoose) add("dispatch", `loose:${r.key}`, null, `${r.batchNo ?? "Batch"} · ${r.item}`, `${r.customer}: ${kg(r.qty)} finished.`, "Deliver", { kind: "go", href: "/supply-chain/customer-deliveries" });

  // One invoice per customer: everything delivered to them that nobody has billed.
  const billTo = new Map<string, WorkFacts["toInvoice"]>();
  for (const d of f.toInvoice) billTo.set(d.partyId, [...(billTo.get(d.partyId) ?? []), d]);
  for (const [partyId, ds] of billTo) {
    add("accounts", partyId, ds.map(d => d.date).sort()[0], ds[0].customer, `${kg(ds.reduce((s, d) => s + d.qty, 0))} delivered and not billed: ${ds.map(d => d.deliveryNo ?? "a delivery").join(", ")}.`,
      "Create the invoice", { kind: "invoice", deliveryIds: ds.map(d => d.id) }, "soon");
  }
  // A question about the colour is the lab's to answer; anything else, whoever plans the work.
  for (const m of f.messages) {
    const late = m.hours >= REPLY_WITHIN_HOURS, said = m.last.replace(/\s+/g, " "), key = `message:${m.partyId}:${m.orderId ?? "other"}`;
    const title = `${m.partyName} wrote${m.orderRef ? ` about order ${m.orderRef}` : ""}`, act: WorkAct = { kind: "messages", partyId: m.partyId, orderId: m.orderId };
    const detail = `${m.count > 1 ? `${m.count} messages. ` : ""}"${said.length > 140 ? `${said.slice(0, 139)}…` : said}"${late ? ` Waiting ${m.hours < 48 ? "since yesterday" : `${Math.floor(m.hours / 24)} days`}.` : ""}`;
    if (m.colour) add("lab", key, null, title, detail, "Answer", act, late ? "late" : "soon");
    if (m.other) add("planner", key, null, title, detail, "Answer", act, late ? "late" : "soon");
    if (late) add("manager", key, null, title, detail, "Answer", act, "late");
  }
  for (const o of f.overDays) add("manager", `over:${o.machine}:${o.day}`, o.day, `${o.machine} is over-booked`, "More hours are planned than the machine has that day.", "Open the schedule", { kind: "go", href: "/supply-chain/schedule" }, "late");
  for (const b of f.runningLong) add("manager", `long:${b.id}`, null, `${b.batchNo ?? "Batch"} is running long`, `${b.hours} hours on ${b.machine}, usually ${b.expected}.`, "Open", { kind: "go", href: "/supply-chain/loads" }, "soon");

  return out.sort((a, b) => RANK[a.state] - RANK[b.state] || (a.date ?? "9999").localeCompare(b.date ?? "9999") || a.title.localeCompare(b.title));
}
