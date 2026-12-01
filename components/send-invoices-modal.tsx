"use client";

import { Drawer } from "@/components/form-kit";
import { Send } from "lucide-react";
import { useSendInvoices, type SendRow } from "@/components/send-invoices/use-send-invoices";
import { SendPanel } from "@/components/send-invoices/send-panel";

export type { SendRow };

/**
 * Shared "send invoices" composer — Collections Board (bulk) + invoice detail.
 *
 * Grouped by CUSTOMER. One email per customer, carrying only that customer's
 * invoices and its own reference number. An email never spans two customers
 * unless a human explicitly ticks a merge.
 *
 * It used to group by email DOMAIN, on the reasoning that a shared domain means
 * a shared organisation. See lib/send-grouping.ts for why that is unsafe and
 * what replaced it.
 *
 * The state, the send and the controls live in components/send-invoices/ so the
 * Customer Inbox composer can offer the same options inline; this is the
 * drawer around them.
 */
export function SendInvoicesModal({ rows, ccy, orgName, logoUrl, onClose, onSent, toast, initialBody }: {
  rows: SendRow[];
  /** A message already written elsewhere. When set it wins over the org's
   *  default template, which would otherwise replace it a moment after the
   *  window opens. */
  initialBody?: string;
  ccy: string;
  orgName?: string;
  logoUrl?: string | null;
  onClose: () => void;
  onSent: () => void;
  toast?: (m: string, t?: string) => void;
}) {
  const s = useSendInvoices({ rows, toast, onSent, onFinished: onClose, initialBody });
  const { sendable, multiGroup, willSplit, sending, sentCount, totalToSend, queuedJobId, send } = s;

  return (
    /* A drawer, not a centred dialog. This is a long form — merge choices, the
       recipient list, CC, template, subject, body, attachments — and in the
       dialog the whole box scrolled, so "Send 228 invoices", the one action
       that matters, sat below the fold. The drawer pins it. */
    <Drawer
      size="lg"
      onClose={onClose}
      title={`Send ${rows.length} invoice${rows.length !== 1 ? "s" : ""}${willSplit ? ` · ${sendable.length} recipients` : ""}`}
      subtitle={<>Reference: <span className="font-mono text-emerald-400">generated automatically{willSplit ? ", one per email" : ""}</span></>}
      footer={
        <div className="flex items-center gap-2 w-full">
            {/* Spacer so Cancel/Send stay right-aligned when there is no job
                link yet — the link itself carries mr-auto once it appears. */}
            {!queuedJobId && <div className="flex-1" />}
            {queuedJobId && (
              // The job is on the server now — this tab is only watching it. Say
              // where the record lives, in case the user closes the tab or the
              // run outlasts their attention.
              <a href={`/batch/history?op=send&job=${queuedJobId}`} target="_blank" rel="noopener"
                 className="mr-auto text-[12px] font-medium text-emerald-400 hover:text-emerald-300 underline underline-offset-2">
                View in Email History
              </a>
            )}
            <button onClick={onClose} className="px-4 py-2 text-[13px] font-medium text-stone-400 hover:text-stone-200">Cancel</button>
            <button onClick={send} disabled={sending || sendable.length === 0}
              className="flex items-center gap-2 px-4 py-2 bg-primary text-white text-[13px] font-semibold rounded-lg hover:bg-primary-hover disabled:opacity-50">
              {sending && <span className="inline-block w-4 h-4 border-2 border-white/40 border-t-white rounded-full animate-spin" />}
              <Send size={14} />
              {sending
                // A 224-email run takes minutes; a bare "Sending…" leaves no way
                // to tell progress from a hang.
                ? (multiGroup ? `Sending ${sentCount} of ${totalToSend || sendable.length}…` : "Sending…")
                : multiGroup ? `Send ${sendable.length} emails` : "Send email"}
            </button>
        </div>
      }
    >
      <SendPanel s={s} />
    </Drawer>
  );
}
