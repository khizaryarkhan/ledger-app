/**
 * Track & Trace — append-only audit event log.
 * logEvent() is always wrapped in try/catch so logging NEVER breaks primary actions.
 */
import { db } from "@/db";
import { auditEvents } from "@/db/schema";

export type EventType =
  // ── Receivables ──────────────────────────────────────────────────────────
  | "email_sent"       // automated reminder email dispatched
  | "email_manual"     // manually composed email sent
  | "note_added"       // internal note added
  | "stage_changed"    // collection stage changed on invoice
  | "payment_recorded" // payment (full or partial) posted
  | "promise_to_pay"   // promise-to-pay date set/updated
  | "dispute_raised"   // dispute reason set
  | "programme_toggled"   // auto-reminder programme on/off
  | "chase_mode_changed"  // customer chase level changed (customer ↔ project)
  | "invoice_synced"   // QBO sync created/updated this invoice
  | "contact_updated"  // contact details changed
  | "user_login"               // a user authenticated
  | "user_deactivated"         // a user's access was removed/deactivated
  | "user_role_changed"        // a user's role was changed
  | "org_role_saved"           // a custom role was created or edited (Settings → Roles)
  | "org_role_deleted"         // a custom role was deleted
  | "impersonation_started"    // a super admin signed in as this user (read-only)
  | "person_details_updated"   // personal / bank details changed (field names only, never values)
  | "user_password_reset"      // an admin reset a user's password (link or manual)
  | "integration_connected"    // QBO/Xero/Gmail/MS connection established
  | "integration_disconnected" // QBO/Xero/Gmail/MS connection removed
  | "data_exported"            // audit trail / report exported
  | "mcp_read"                 // an AI client (MCP) read data as this user
  | "mcp_write"                // an AI client (MCP) created/changed data as this user
  | "mcp_delete"               // an AI client (MCP) deleted data as this user
  | "qbo_api_call"             // a QuickBooks API passthrough call (meta.via: app | mcp)
  | "ai_switches_changed"      // an admin turned AI-connection writes/deletes on or off
  | "pax_model_saved"          // a user connected or changed their PAX Console model (never logs the key)
  | "pax_model_removed"        // a user removed their PAX Console model and key
  | "pax_policy_saved"         // an admin changed which providers / changes PAX Console allows
  | "mo_expired_lot_used"       // a manufacturing order completion consumed an expired lot (allocated with a reason)
  | "pax_proposal"            // a PAX Console model proposed a change, or the user rejected one (nothing ran)
  | "pax_consent"            // a user acknowledged that PAX Console sends data to their chosen provider
  | "pax_agent_read"         // a dye house agent asked for a report: which agent, the exact request and the outcome (never the figures)
  | "pax_feedback"           // a user marked an answer as right or wrong
  | "pax_turn"               // one PAX Console answer: tokens, timings, tool names and outcome (numbers only, never text)
  | "pax_report_schedule"    // a user put a saved report on an email schedule, or took it off (ids and hour only)
  | "pax_alert"              // a user switched an alert on or off (kind only)
  | "pax_message_sent"       // a scheduled report or an alert was emailed to its owner (ids and kinds, never figures)
  | "pax_report_saved"       // a user saved a PAX Console report (ids, dataset, date mode only)
  | "pax_report_run"         // a saved report was refreshed (ids, dataset, row counts only, never figures)
  | "pax_report_deleted"     // a user deleted a saved report
  // ── Payables / Procurement ───────────────────────────────────────────────
  | "purchase_request_created"
  | "purchase_request_submitted"
  | "purchase_request_approved"
  | "purchase_request_rejected"
  | "purchase_order_created"
  | "purchase_order_submitted"
  | "purchase_order_approved"
  | "purchase_order_rejected"
  | "purchase_order_pushed"
  | "purchase_order_push_failed"
  | "bill_synced"
  | "bill_reviewed"
  | "bill_approved"
  | "bill_rejected"
  | "bill_on_hold"
  | "bill_ready_for_payment"
  | "bill_approval_note_pushed"
  | "supplier_query_created"
  | "supplier_query_resolved"
  | "payment_run_created"
  | "payment_run_submitted"
  | "payment_run_approved"
  | "payment_run_scheduled"
  | "payables_master_data_synced"
  // ── Document history (QBO form-parity, Phase 5) ─────────────────────────
  // Distinct from email_sent/email_manual above — those are the Receivables
  // chase-email timeline, keyed on invoiceId; document_emailed covers any
  // document type via DocumentEmailModal (Bill, Estimate, PO, Payment, …),
  // keyed on docType/docId instead, so the two never get conflated in either
  // timeline.
  | "document_created"
  | "document_edited"
  | "document_reversed"
  | "document_deleted"
  | "document_emailed"
  | "attachment_added"
  | "attachment_removed"
  // Bills of materials (BOM Builder). Keyed on docType "bom" / the BOM id.
  | "bom_created"
  | "bom_edited"
  | "bom_deleted"
  // A stock lot's expiry date was set, corrected or cleared. Keyed on the lot id.
  | "lot_expiry_set"
  // The finished weight of a dyed batch was corrected after it was finished. meta: batch, lot, from, to, reason.
  | "batch_weight_corrected"
  // The lab found that received goods are another fabric than the store recorded. meta: lot, from, to.
  | "lot_fabric_corrected"
  // A customer approved a colour, more fabrics were put under it, or it was withdrawn. meta: approvalNo, plus what changed.
  | "colour_approved" | "colour_approval_covered" | "colour_approval_new_card" | "colour_approval_withdrawn"
  // A customer's private page was opened to them, switched off, or they answered a lab dip on it. meta: dipId, decision.
  | "customer_window_shared" | "customer_window_stopped" | "customer_window_answer" | "customer_window_message" | "customer_window_reply"
  // EDI (0145): a file generated for a document, marked sent, or voided. Keyed on docType "trade" / the PO id.
  | "edi_generated"
  | "edi_sent"
  | "edi_gateway_created"
  | "edi_gateway_revoked"
  | "edi_voided"
  | "edi_received"
  // A report left the system as Excel, PDF or a printout. meta: report title, format, row count.
  | "report_exported";

export interface LogEventArgs {
  orgId: string;
  eventType: EventType;
  customerId?: string | null;
  projectId?: string | null;
  invoiceId?: string | null;
  // Document history (Phase 5) — the same "ledger" | "trade" + journal_
  // entries.id/trade_documents.id discriminator Print/Download, Email/Send
  // and Attachments already use. Independent of customerId/projectId/
  // invoiceId above: a Bill or Payment has a docId but no invoiceId at all.
  docType?: "ledger" | "trade" | "bom" | null;
  docId?: string | null;
  actorId?: string | null;
  actorName?: string | null;
  meta?: Record<string, unknown>;
}

export async function logEvent(args: LogEventArgs): Promise<void> {
  try {
    await db.insert(auditEvents).values({
      orgId:      args.orgId,
      eventType:  args.eventType,
      customerId: args.customerId  ?? null,
      projectId:  args.projectId  ?? null,
      invoiceId:  args.invoiceId  ?? null,
      docType:    args.docType    ?? null,
      docId:      args.docId      ?? null,
      actorId:    args.actorId    ?? null,
      actorName:  args.actorName  ?? null,
      meta:       (args.meta      ?? {}) as any,
      occurredAt: new Date(),
    });
  } catch (e) {
    // Logging must never break the primary action
    console.error("[audit] logEvent failed:", e);
  }
}
