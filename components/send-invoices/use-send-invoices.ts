"use client";

/**
 * The state and the send for "email these invoices", shared by the drawer
 * (SendInvoicesModal) and the Customer Inbox composer. One implementation, so a
 * fix to how a send is grouped, copied or queued lands in both.
 *
 * Grouped by customer ENTITY, one email each, its own reference number; see
 * lib/send-grouping.ts for why it is never grouped by email domain.
 */

import { useState, useEffect, useMemo } from "react";
import { groupByCustomer, mergeCandidates, applyMerges, type SendGroup } from "@/lib/send-grouping";

// Minimal row shape a send needs. BoardRow is a structural superset, so the
// Collections Board can pass its rows directly.
export type SendRow = {
  inv: any;
  custId: string;
  custName: string;
  projName: string | null;
  bal: number;
  days: number;
  email: string | null;
  /** The rep for this row (project's rep, else the customer's). Optional: only
   *  used to show who "CC the rep" will copy. The server looks reps up itself. */
  repName?: string | null;
  repEmail?: string | null;
};

export type EmailTemplate = { id: string; name: string; subject: string; body: string; isDefault?: boolean };

export function useSendInvoices({ rows, toast, onSent, onFinished, initialBody }: {
  rows: SendRow[];
  toast?: (m: string, t?: string) => void;
  /** At least one email went out. */
  onSent: () => void;
  /** The send loop ended, whatever the result (the drawer closes itself here). */
  onFinished?: () => void;
  /** A message already written elsewhere. When defined (even empty) it wins over
   *  the org's default template, which would otherwise replace it a moment after
   *  this mounts. */
  initialBody?: string;
}) {
  const { groups: perCustomer, noEmail } = useMemo(() => groupByCustomer(rows), [rows]);
  const candidates = useMemo(() => mergeCandidates(perCustomer), [perCustomer]);
  const [mergedDomains, setMergedDomains] = useState<Set<string>>(new Set());
  const sendable: SendGroup<SendRow>[] = useMemo(
    () => applyMerges(perCustomer, mergedDomains, candidates),
    [perCustomer, mergedDomains, candidates]);

  const multiGroup = sendable.length > 1;

  // Email templates
  const [emailTemplates, setEmailTemplates] = useState<EmailTemplate[]>([]);
  useEffect(() => {
    fetch("/api/email-templates")
      .then(r => r.ok ? r.json() : [])
      .then((tpls: EmailTemplate[]) => {
        setEmailTemplates(tpls);
        const def = tpls.find(t => t.isDefault);
        if (def) { setSubject(def.subject); if (initialBody === undefined) setBody(def.body); }
      })
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // Per-group recipient overrides. Keyed by group key; a group with no entry
  // uses its customer's own addresses, which is the correct default.
  const [tos, setTos] = useState<Record<string, string>>({});
  const [cc, setCc] = useState("");
  // "CC the rep" is a per-viewer convenience, remembered between sends. Storage
  // can be unavailable, so it only ever sets the starting value.
  const [ccRep, setCcRep] = useState<boolean>(() => {
    try { return localStorage.getItem("send-cc-rep") === "1"; } catch { return false; }
  });
  const toggleCcRep = (v: boolean) => {
    setCcRep(v);
    try { localStorage.setItem("send-cc-rep", v ? "1" : "0"); } catch { /* optional */ }
  };
  const repInfo = useMemo(() => {
    const named = new Map<string, boolean>();           // rep name -> has an email
    sendable.forEach(g => g.rows.forEach(r => { if (r.repName) named.set(r.repName, (named.get(r.repName) ?? false) || !!r.repEmail); }));
    const names = [...named.keys()];
    return { names, missing: names.filter(n => !named.get(n)) };
  }, [sendable]);
  // {ref} is a live placeholder, filled server-side (lib/bulk-send.ts) with the
  // SAME reference that gets stored as the communication's refNumber. This used
  // to be a literal ref baked in here client-side (genEmailRef(), shown once as
  // "baseRef") — a DIFFERENT ref than the one the server later generated and
  // stored, so the "Last Email Ref" column (read from refNumber) never matched
  // what the customer actually received, and a multi-recipient send printed one
  // customer's ref in every other customer's email too. Never resolve {ref} to
  // a literal value client-side — the server is the single source of truth.
  const [subject, setSubject] = useState(`Open Invoices — Ref {ref}`);
  const [body, setBody] = useState(initialBody ??
    `Hi,\n\nPlease find attached a statement of your open invoices along with copies of each invoice for your reference.\nCould you please share the expected payment dates at your earliest convenience?\nFeel free to reach out if you have any questions.`
  );
  const [attachPdf, setAttachPdf] = useState(true);
  const [attachStatement, setAttachStatement] = useState(true);
  const [includePortal, setIncludePortal] = useState(true);
  const [sending, setSending] = useState(false);
  const [sentCount, setSentCount] = useState(0);    // progress across a bulk run
  const [totalToSend, setTotalToSend] = useState(0); // as the SERVER grouped it
  const [queuedJobId, setJobId] = useState<string | null>(null);

  const willSplit = multiGroup; // one email per group, distinct refs

  // The browser no longer sends the emails. It hands the selection and the
  // composed message to the server, which decides who gets which email and
  // runs the job on the same durable chunk engine as every other bulk
  // operation. Closing this tab no longer stops the run.
  async function send() {
    if (sendable.length === 0) { toast?.("None of these invoices have an email on file", "error"); return; }
    setSending(true);
    try {
      const res = await fetch("/api/invoices/bulk-send", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          invoiceIds: sendable.flatMap(g => g.rows.map(r => r.inv.id)),
          subject, body, cc: cc || undefined, ccRep,
          attachPdf, attachStatement, includePortal,
          mergeDomains: [...mergedDomains],
          toOverrides: tos,
        }),
      });
      const d = await res.json().catch(() => ({}));
      // Don't close on failure — the composed subject and body would be lost.
      if (!res.ok) { toast?.(d?.error || "Couldn't queue the send", "error"); setSending(false); return; }

      const jobId = d.jobId as string;
      setJobId(jobId);
      setTotalToSend(d.emails ?? sendable.length);
      if (ccRep && Array.isArray(d.repsWithoutEmail) && d.repsWithoutEmail.length) {
        toast?.(`Not copied: no email on file for ${d.repsWithoutEmail.join(", ")}`, "error");
      }
      // Best-effort nudge, matching every other chunked start route — the
      // Inngest event is what actually drives the run.
      fetch(`/api/batch/jobs/${jobId}/run-chunk-now`, { method: "POST" }).catch(() => {});

      // Poll for progress. If this tab goes away the job carries on regardless;
      // Job History and the watchdog both pick it up.
      // Bounded: the job outlives this tab by design, so the poll's job is to
      // report progress, not to babysit. If it is still going after ~30 minutes
      // (or the browser cannot reach us), say where to look instead of spinning
      // forever on a loop nobody can see.
      const POLL_MS = 1500;
      const MAX_POLLS = Math.round((30 * 60 * 1000) / POLL_MS);
      let done = false;
      for (let attempt = 0; !done; attempt++) {
        if (attempt >= MAX_POLLS) {
          toast?.("Still sending — it will finish in the background. Open Email History (Receivables) for the result.");
          break;
        }
        await new Promise(r => setTimeout(r, POLL_MS));
        const p = await fetch(`/api/batch/jobs/${jobId}`).then(r => r.ok ? r.json() : null).catch(() => null);
        if (!p?.status) continue;
        setSentCount((p.successCount ?? 0) + (p.errorCount ?? 0));
        if (p.status === "done" || p.status === "failed") {
          done = true;
          const okCount = p.successCount ?? 0;
          const failed = p.errorCount ?? 0;
          const skipped = d.skippedNoEmail ? ` · ${d.skippedNoEmail} skipped (no email)` : "";
          if (okCount > 0) {
            toast?.(`Sent ${okCount} email${okCount !== 1 ? "s" : ""}${failed ? ` · ${failed} failed` : ""}${skipped}`);
            onSent();
          } else {
            toast?.(p.lastChunkError || `No emails sent${failed ? ` · ${failed} failed` : ""}`, "error");
          }
        }
      }
      onFinished?.();
    } catch (e: any) {
      // Leave the form open so nothing the user typed is lost.
      toast?.(e?.message || "Couldn't queue the send", "error");
    } finally { setSending(false); setSentCount(0); }
  }

  const applyTemplate = (id: string) => {
    const tpl = emailTemplates.find(t => t.id === id);
    if (!tpl) return;
    setSubject(tpl.subject);
    setBody(tpl.body);
  };

  return {
    sendable, noEmail, candidates, mergedDomains, setMergedDomains, multiGroup, willSplit,
    emailTemplates, applyTemplate, tos, setTos, cc, setCc, ccRep, toggleCcRep, repInfo,
    subject, setSubject, body, setBody,
    attachPdf, setAttachPdf, attachStatement, setAttachStatement, includePortal, setIncludePortal,
    sending, sentCount, totalToSend, queuedJobId, send,
  };
}

export type SendState = ReturnType<typeof useSendInvoices>;
