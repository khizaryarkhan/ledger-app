"use client";

/**
 * Doing a job's next step from wherever it is shown. One place opens the drawer for each step, so the Job Board and the
 * dye lot page cannot offer different things. Steps that need the whole job in view open its page.
 */

import { useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { PreflightDrawer } from "@/components/dye-lots/preflight-drawer";
import { FinishingDrawer } from "@/components/dye-lots/finishing-drawer";
import { LoadDetailDrawer } from "@/components/loads/load-detail-drawer";
import { NewDeliveryDrawer } from "@/components/customer-stock/deliveries";
import { InvoiceDeliveriesDrawer } from "@/components/customer-stock/invoice-drawer";
import type { JobAction, JobNext } from "@/lib/dyeing/job-flow";

export type JobRef = { id: string; dyeLotNo: string; partyId: string; toInvoice: { id: string }[] };
type Open = { job: JobRef; next: JobNext };

/** Steps done on the dye lot page itself; elsewhere they open it with ?do=<action>. */
export const PAGE_ACTIONS: readonly JobAction[] = ["plan", "formula", "report", "labdip"];

export function useJobActions({ onChanged, onPage }: {
  onChanged: (message?: string) => void;
  /** Given by the dye lot page, which does its own steps in place. */
  onPage?: (next: JobNext) => void;
}): { act: (job: JobRef, next: JobNext) => void; drawer: ReactNode } {
  const router = useRouter();
  const [open, setOpen] = useState<Open | null>(null);
  const done = (message?: string) => { setOpen(null); onChanged(message); };

  function act(job: JobRef, next: JobNext) {
    if (next.action === "rework") { router.push("/supply-chain/rework-returns"); return; }
    if (PAGE_ACTIONS.includes(next.action)) {
      if (onPage) onPage(next); else router.push(`/supply-chain/dye-lots/${job.id}?do=${next.action}`);
      return;
    }
    setOpen({ job, next });
  }

  let drawer: ReactNode = null;
  if (open) {
    const { job, next } = open;
    const batchId = next.batchId;
    if (next.action === "deliver") drawer = <NewDeliveryDrawer partyId={job.partyId} dyeLotNo={job.dyeLotNo} onClose={() => setOpen(null)} onDone={done} />;
    else if (next.action === "invoice") drawer = <InvoiceDeliveriesDrawer deliveryIds={job.toInvoice.map(d => d.id)} onClose={() => setOpen(null)} onDone={done} />;
    else if (batchId && next.action === "start") drawer = <PreflightDrawer batchId={batchId} onClose={() => setOpen(null)} onStarted={done} />;
    else if (batchId && next.action === "work") drawer = <FinishingDrawer batchId={batchId} onClose={() => done()} />;
    else if (batchId && next.action === "resolve") drawer = <LoadDetailDrawer id={batchId} onClose={() => done()} onChanged={done} />;
  }
  return { act, drawer };
}
