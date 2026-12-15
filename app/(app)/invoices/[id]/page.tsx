"use client";

import { BackLink } from "@/components/back-link";
import { useState, useMemo, useRef, useEffect } from "react";
import { useParams, useRouter } from "next/navigation";
import Link from "next/link";
import { useData } from "@/components/data-provider";
import { Card, Badge, Button, Modal, EmptyState, stageBadge, dueStatusBadge } from "@/components/ui";
import { Timeline, EmailComposer, PaymentModal, DisputeModal, PromiseModal, TaskModal, TasksList } from "@/components/feature";
import { PromiseDisputePanel } from "@/components/promise-dispute-panel";
import { SendInvoicesModal } from "@/components/send-invoices-modal";
import { fmt, formatDate, daysOverdue, getDueStatus, sourceLabel, sourceBadgeVariant } from "@/lib/format";
import { ArrowLeft, Mail, CreditCard, AlertOctagon, CalendarClock, CheckSquare, FileText, Clock, Download, Loader, Trash2, ChevronDown, ExternalLink, MoreHorizontal } from "lucide-react";
import { isPaidOrClosed as isInvoicePaidOrClosed } from "@/lib/receivable-composition";
import { tell } from "@/lib/dialogs";

// Each of these maps to one of QBO's three preconditions for issuing a payment
// link (see QboPayLinkReason in lib/qbo-token.ts) — a different fix per case,
// so the message names the actual blocker instead of shrugging.
const PAY_LINK_MESSAGES: Record<string, string> = {
  not_qbo:                  "Online payment links come from QuickBooks — this invoice isn't a QuickBooks invoice.",
  disabled_for_org:         "Online payment links are switched off for this organisation — turn them back on in Settings → Company → Customer portal.",
  qbo_not_connected:        "QuickBooks isn't connected for this organisation — reconnect it in Settings.",
  company_payments_disabled:"QuickBooks Payments isn't switched on for this company, so QuickBooks won't issue payment links. Turn on online payments in QuickBooks (Settings → Payments), then try again.",
  invoice_online_payment_off:"Online card and bank-transfer payments are both unticked on this invoice in QuickBooks. Tick at least one on the invoice, then try again.",
  no_bill_email:            "QuickBooks needs a customer email address on this invoice before it will issue a payment link — add one in QuickBooks, then try again.",
  no_link_returned:         "QuickBooks didn't return a payment link for this invoice, even though online payments look enabled. Check the invoice in QuickBooks.",
  lookup_failed:            "Couldn't reach QuickBooks to fetch the payment link — try again in a moment.",
};

export default function InvoiceDetailPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { invoices, customers, projects, contacts, communications, tasks, orgSettings, refresh, toast } = useData() as any;
  const [tab, setTab] = useState<"overview" | "comms" | "tasks" | "lines">("overview");
  const [showCompose, setShowCompose] = useState(false);
  const [replyContext, setReplyContext] = useState<any>(null);
  const [showPay, setShowPay] = useState(false);
  const [showDispute, setShowDispute] = useState(false);
  const [showPromise, setShowPromise] = useState(false);
  const [showTask, setShowTask] = useState(false);
  const [downloadingPdf, setDownloadingPdf] = useState(false);
  const [loadingPayLink, setLoadingPayLink] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [showStageMenu, setShowStageMenu] = useState(false);
  const [stageSaving, setStageSaving] = useState(false);
  const stageMenuRef = useRef<HTMLDivElement>(null);
  const [showMore, setShowMore] = useState(false);
  const moreMenuRef = useRef<HTMLDivElement>(null);

  const inv = invoices.find(i => i.id === id);
  const [linkedTxns, setLinkedTxns] = useState<any[]>([]);
  useEffect(() => {
    if (!id) return;
    fetch(`/api/invoices/${id}`).then(r => r.json())
      .then(d => setLinkedTxns(Array.isArray(d?.linkedTransactions) ? d.linkedTransactions : [])).catch(() => setLinkedTxns([]));
  }, [id]);
  if (!inv) {
    return (
      <div className="p-6">
        <EmptyState icon={FileText} title="Invoice not found" description="It may have been deleted or moved."
          action={<Button onClick={() => router.push("/invoices")}>Back to invoices</Button>} />
      </div>
    );
  }

  // /api/invoices/[id]/pdf now renders native invoices too (headless-Chromium
  // engine, lib/pdf/document-pdf.ts) — this gate used to only know about
  // QBO/Xero, which silently hid the button for every native invoice even
  // after the route itself could serve one.
  const canDownloadPdf =
    (inv.qboId && !inv.qboId.startsWith("CM-")) ||
    (inv.xeroId && !inv.xeroId.startsWith("CN-")) ||
    !!inv.journalEntryId;

  // Opens QBO's own hosted "Review and pay" page — QBO-only (see CLAUDE.md "AR
  // invoice emails — QBO 'Pay online' link"). Fetched on demand rather than on
  // every page load. Hidden when the org has opted out, so a client that can't
  // take online payments never sees a button that can only explain itself.
  const canPayOnline = !!(inv.qboId && !inv.qboId.startsWith("CM-") && !(inv.xeroId && !inv.xeroId.startsWith("CN-")))
    && (orgSettings?.payLinksEnabled ?? true);

  const handlePayOnline = async () => {
    if (!canPayOnline) return;
    setLoadingPayLink(true);
    try {
      const res = await fetch(`/api/invoices/${inv.id}/pay-link`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { tell(data.error || "Failed to get payment link"); return; }
      if (!data.payUrl) { tell(PAY_LINK_MESSAGES[data.reason as string] ?? PAY_LINK_MESSAGES.no_link_returned); return; }
      window.open(data.payUrl, "_blank", "noopener,noreferrer");
    } catch {
      tell("Failed to get payment link");
    } finally {
      setLoadingPayLink(false);
    }
  };

  const handleDownloadPdf = async () => {
    if (!canDownloadPdf) return;
    setDownloadingPdf(true);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30_000);
    try {
      const res = await fetch(`/api/invoices/${inv.id}/pdf`, { signal: controller.signal });
      clearTimeout(timer);
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        tell(err.error || "Failed to download PDF");
        return;
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `Invoice-${inv.invoiceNumber}.pdf`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e: any) {
      clearTimeout(timer);
      if (e?.name === "AbortError") tell("PDF download timed out — please try again.");
      else tell("Failed to download PDF");
    } finally {
      setDownloadingPdf(false);
    }
  };

  const customer = customers.find(c => c.id === inv.customerId);
  const project = projects.find(p => p.id === inv.projectId);
  const customerContacts = contacts.filter(c => c.customerId === inv.customerId);
  const invComms = useMemo(() => communications.filter(c => c.invoiceId === id), [communications, id]);
  const invTasks = useMemo(() => tasks.filter(t => t.invoiceId === id), [tasks, id]);
  const isPaidOrClosed = isInvoicePaidOrClosed(inv);
  const out = isPaidOrClosed ? 0 : inv.total - (inv.paid || 0);
  const df = orgSettings?.dateFormat || "DD MMM YYYY";

  // Derive stage list from org settings (handles both string[] and Stage-object[] formats)
  const rawStages: any[] = orgSettings?.stages ?? [
    "New", "Open", "1st Reminder Sent", "2nd Reminder Sent", "Final Demand Sent",
    "Disputed", "On Hold", "Promise to Pay", "Escalated", "Legal", "Closed",
  ];
  const orgStages: string[] = rawStages
    .map((s) => (typeof s === "string" ? s : (s.label ?? s.key ?? "")))
    .filter(Boolean);

  const handleStageChange = async (newStage: string) => {
    if (newStage === inv.collectionStage) { setShowStageMenu(false); return; }
    setStageSaving(true);
    setShowStageMenu(false);
    try {
      await fetch(`/api/invoices/${inv.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ collectionStage: newStage }),
      });
      await refresh();
    } catch {
      tell("Failed to update stage");
    } finally {
      setStageSaving(false);
    }
  };

  // Close stage menu when clicking outside
  useEffect(() => {
    if (!showStageMenu) return;
    const handler = (e: MouseEvent) => {
      if (stageMenuRef.current && !stageMenuRef.current.contains(e.target as Node)) {
        setShowStageMenu(false);
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [showStageMenu]);

  // Close the More menu when clicking outside
  useEffect(() => {
    if (!showMore) return;
    const handler = (e: MouseEvent) => {
      if (moreMenuRef.current && !moreMenuRef.current.contains(e.target as Node)) setShowMore(false);
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [showMore]);

  /** Billing email priority: invoice → primary contact → customer email */
  const primaryContact = contacts.find((c: any) => c.customerId === inv.customerId && c.isPrimary && c.email);
  const resolvedEmail = inv.billingEmail || primaryContact?.email || customer?.email || null;

  const handleDelete = async () => {
    setDeleting(true);
    try {
      await fetch(`/api/invoices/${inv.id}`, { method: "DELETE" });
      router.push("/invoices");
    } catch {
      tell("Failed to delete invoice");
      setDeleting(false);
    }
  };

  const overdueDays = daysOverdue(inv.dueDate);
  const iconBtn = "h-9 w-9 inline-flex items-center justify-center rounded-md ring-1 ring-stone-700 bg-stone-800 text-stone-300 hover:bg-stone-700 hover:text-stone-100 disabled:opacity-50 transition-colors";

  return (
    <div className="flex flex-col h-[calc(100vh-44px)]">
      <div className="px-6 py-4 border-b border-stone-800 bg-stone-950 flex-shrink-0">
        <BackLink fallback="/invoices" className="inline-flex items-center gap-1.5 text-[12px] text-stone-500 hover:text-stone-200 mb-2">
          <ArrowLeft size={13} /> Back
        </BackLink>
        <div className="flex items-start justify-between gap-6 flex-wrap">
          <div className="min-w-0">
            <div className="flex items-center gap-2.5 flex-wrap">
              <h1 className="text-xl font-semibold text-white tracking-tight">Invoice {inv.invoiceNumber}</h1>
              <Badge variant={sourceBadgeVariant(inv.source)}>{sourceLabel(inv.source)}</Badge>
              <Badge variant={dueStatusBadge(getDueStatus(inv))}>{getDueStatus(inv)}</Badge>
              {/* Clickable stage badge with dropdown */}
              <div ref={stageMenuRef} className="relative">
                <button
                  onClick={() => setShowStageMenu((v) => !v)}
                  disabled={stageSaving}
                  className="inline-flex items-center gap-1 focus:outline-none"
                  title="Change stage"
                >
                  <Badge variant={stageBadge(inv.collectionStage)}>
                    {stageSaving ? "Saving…" : inv.collectionStage}
                  </Badge>
                  <ChevronDown size={12} className="text-stone-400 -ml-0.5" />
                </button>
                {showStageMenu && (
                  <div className="absolute left-0 top-full mt-1 z-50 bg-card rounded-lg shadow-lg ring-1 ring-stone-700 py-1 min-w-[190px]">
                    {orgStages.map((stage) => (
                      <button
                        key={stage}
                        onClick={() => handleStageChange(stage)}
                        className={`w-full text-left px-3 py-1.5 text-[13px] hover:bg-stone-800 flex items-center gap-2 ${stage === inv.collectionStage ? "font-semibold text-white" : "text-stone-300"}`}
                      >
                        <span className={`w-1.5 h-1.5 rounded-full flex-shrink-0 ${stage === inv.collectionStage ? "bg-emerald-500" : ""}`} />
                        {stage}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
            <div className="flex items-center gap-2 text-sm text-stone-400 mt-1 flex-wrap">
              <Link href={customer ? `/customers/${customer.id}` : "#"} className="font-medium text-stone-200 hover:underline">{customer?.name}</Link>
              {project && <><span className="text-stone-600">·</span><span>{project.name}</span></>}
              {inv.poNumber && <><span className="text-stone-600">·</span><span className="text-[12px]">PO {inv.poNumber}</span></>}
            </div>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <Button variant="secondary" icon={CalendarClock} onClick={() => setShowPromise(true)}
              disabled={isPaidOrClosed} title={isPaidOrClosed ? "Invoice is settled — no commitment needed" : undefined}>Commit to pay</Button>
            <Button variant="secondary" icon={AlertOctagon} onClick={() => setShowDispute(true)}
              disabled={isPaidOrClosed} title={isPaidOrClosed ? "Invoice is settled — cannot dispute" : undefined}>Dispute</Button>
            <Button variant="secondary" icon={CreditCard} onClick={() => setShowPay(true)}>Record payment</Button>
            <Button icon={Mail} onClick={() => setShowCompose(true)}>Send email</Button>
            <span className="w-px h-6 bg-stone-800 mx-0.5" />
            {canDownloadPdf && (
              <button onClick={handleDownloadPdf} disabled={downloadingPdf} className={iconBtn} title="Download PDF" aria-label="Download PDF">
                {downloadingPdf ? <Loader size={15} className="animate-spin" /> : <Download size={15} />}
              </button>
            )}
            {canPayOnline && (
              <button onClick={handlePayOnline} disabled={loadingPayLink} className={iconBtn} aria-label="Pay online"
                title="Open the hosted QuickBooks payment page">
                {loadingPayLink ? <Loader size={15} className="animate-spin" /> : <ExternalLink size={15} />}
              </button>
            )}
            <button onClick={() => setShowTask(true)} className={iconBtn} title="Add task" aria-label="Add task"><CheckSquare size={15} /></button>
            <div ref={moreMenuRef} className="relative">
              <button onClick={() => setShowMore((v) => !v)} className={iconBtn} title="More" aria-label="More actions"><MoreHorizontal size={16} /></button>
              {showMore && (
                <div className="absolute right-0 top-full mt-1 z-50 bg-card rounded-lg shadow-lg ring-1 ring-stone-700 py-1 min-w-[170px]">
                  <button onClick={() => { setShowMore(false); setConfirmDelete(true); }}
                    className="w-full text-left px-3 py-1.5 text-[13px] text-rose-500 hover:bg-stone-800 flex items-center gap-2">
                    <Trash2 size={14} /> Delete invoice
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto px-6 py-5">
      <div className="max-w-[1400px] mx-auto">
      <div className="grid grid-cols-2 lg:grid-cols-4 bg-card rounded-lg border border-stone-800 shadow-sm shadow-stone-950/5 divide-x divide-stone-800 mb-6">
        <div className="px-5 py-4">
          <div className="text-[11px] uppercase tracking-wider text-stone-500 font-semibold mb-1.5">Total</div>
          <div className="text-xl font-semibold text-white tabular-nums">{fmt.money(inv.total, inv.currency)}</div>
        </div>
        <div className="px-5 py-4">
          <div className="text-[11px] uppercase tracking-wider text-stone-500 font-semibold mb-1.5">Paid</div>
          <div className="text-xl font-semibold text-emerald-500 tabular-nums">{fmt.money(inv.paid || 0, inv.currency)}</div>
        </div>
        <div className="px-5 py-4">
          <div className="text-[11px] uppercase tracking-wider text-stone-500 font-semibold mb-1.5">Outstanding</div>
          <div className="text-xl font-semibold text-white tabular-nums">{fmt.money(out, inv.currency)}</div>
        </div>
        <div className="px-5 py-4">
          <div className="text-[11px] uppercase tracking-wider text-stone-500 font-semibold mb-1.5">Due</div>
          <div className="text-xl font-semibold text-white tabular-nums">{formatDate(inv.dueDate, df)}</div>
          {overdueDays > 0 && !isPaidOrClosed && <div className="text-[12px] text-rose-500 font-medium mt-0.5">{overdueDays} days overdue</div>}
        </div>
      </div>

      <div className="border-b border-stone-800 mb-5">
        <div className="flex items-center gap-1">
          {[
            { id: "overview", label: "Overview" },
            { id: "lines", label: `Line items (${(inv.lineItems || []).length})` },
            { id: "comms", label: `Communications (${invComms.length})` },
            { id: "tasks", label: `Tasks (${invTasks.length})` },
          ].map(t => (
            <button key={t.id} onClick={() => setTab(t.id as any)}
              className={`px-3 py-2 text-[13px] font-medium border-b-2 -mb-px transition-colors ${tab === t.id ? "border-primary text-white" : "border-transparent text-stone-500 hover:text-stone-200"}`}>
              {t.label}
            </button>
          ))}
        </div>
      </div>

      {tab === "overview" && (
        <div className="grid grid-cols-3 gap-3">
          <Card className="col-span-2">
            <h3 className="text-sm font-semibold text-white mb-4">Invoice details</h3>
            <dl className="grid grid-cols-2 gap-x-6 gap-y-3 text-sm text-stone-200">
              <div><dt className="text-xs text-stone-500 mb-0.5">Invoice date</dt><dd>{formatDate(inv.invoiceDate, df)}</dd></div>
              <div><dt className="text-xs text-stone-500 mb-0.5">Due date</dt><dd>{formatDate(inv.dueDate, df)}</dd></div>
              <div><dt className="text-xs text-stone-500 mb-0.5">Payment terms</dt><dd>{inv.paymentTerms} days</dd></div>
              <div><dt className="text-xs text-stone-500 mb-0.5">Currency</dt><dd>{inv.currency}</dd></div>
              <div><dt className="text-xs text-stone-500 mb-0.5">Subtotal</dt><dd className="tabular-nums">{fmt.money(inv.amount, inv.currency)}</dd></div>
              <div><dt className="text-xs text-stone-500 mb-0.5">Tax</dt><dd className="tabular-nums">{fmt.money(inv.taxAmount, inv.currency)}</dd></div>
              <div className="col-span-2">
                <dt className="text-xs text-stone-500 mb-0.5">
                  Billing email
                  {resolvedEmail && (
                    <span className="ml-2 font-normal normal-case text-stone-400">
                      {inv.billingEmail ? "· from QBO" : primaryContact?.email === resolvedEmail ? "· from contact" : "· from customer"}
                    </span>
                  )}
                </dt>
                <dd>
                  {resolvedEmail ? (
                    <div className="flex flex-wrap gap-1.5 mt-0.5">
                      {resolvedEmail.split(",").map((addr: string) => addr.trim()).filter(Boolean).map((addr: string) => (
                        <a key={addr} href={`mailto:${addr}`}
                          className="inline-flex items-center px-2 py-0.5 rounded bg-blue-900/20 text-blue-400 text-[12px] hover:bg-blue-900/30 transition-colors">
                          {addr}
                        </a>
                      ))}
                    </div>
                  ) : (
                    <span className="text-stone-500 italic text-xs">No billing email — add in QBO/Xero or add a contact</span>
                  )}
                </dd>
              </div>
              {inv.lastFollowupDate && <div><dt className="text-xs text-stone-500 mb-0.5">Last followup</dt><dd>{formatDate(inv.lastFollowupDate, df)}</dd></div>}
              {inv.promiseDate && <div><dt className="text-xs text-stone-500 mb-0.5">Commitment date</dt><dd>{formatDate(inv.promiseDate, df)}</dd></div>}
              {inv.disputeDate && <div><dt className="text-xs text-stone-500 mb-0.5">Disputed since</dt><dd>{formatDate(inv.disputeDate, df)}</dd></div>}
            </dl>
            {inv.disputeReason && (
              <div className="mt-4 pt-4 border-t border-stone-800">
                <div className="text-xs text-stone-500 mb-1">Dispute reason</div>
                <div className="text-sm text-rose-200 bg-rose-900/20 ring-1 ring-rose-800/50 rounded-md p-3">{inv.disputeReason}</div>
              </div>
            )}
            {inv.notes && (
              <div className="mt-4 pt-4 border-t border-stone-800">
                <div className="text-xs text-stone-500 mb-1">Notes</div>
                <div className="text-sm text-stone-300 whitespace-pre-wrap">{inv.notes}</div>
              </div>
            )}
          </Card>


          {/* Promise & Dispute event timeline (Customer Response Portal) */}
          <PromiseDisputePanel invoiceId={inv.id} currency={inv.currency} onChange={refresh} />

          {linkedTxns.length > 0 && (
            <Card className="col-span-2">
              <h3 className="text-sm font-semibold text-white mb-3">Linked transactions</h3>
              <div className="space-y-1">
                {linkedTxns.map((lk: any, i: number) => (
                  <div key={i} className="flex items-center gap-3 text-[13px] rounded-lg px-3 py-2 bg-stone-900/60 border border-stone-800">
                    <span className="text-stone-500 w-16">{lk.relation === "credit" ? "credit" : "payment"}</span>
                    <span className="font-mono text-stone-300">{lk.docNumber ?? "—"}</span>
                    <span className="text-stone-500">{lk.date ? formatDate(lk.date, df) : ""}</span>
                    <span className="tabular-nums text-stone-300 ml-auto">{fmt.money(lk.linkedAmount, inv.currency)}</span>
                  </div>
                ))}
              </div>
            </Card>
          )}
        </div>
      )}

      {tab === "lines" && (
        <Card>
          {(inv.lineItems || []).length === 0 ? (
            <div className="text-sm text-stone-500 text-center py-8">No line items — sync with QBO or Xero to populate.</div>
          ) : (
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-stone-800 text-xs text-stone-500 uppercase tracking-wide">
                  <th className="text-left pb-2 font-medium">Description</th>
                  <th className="text-right pb-2 font-medium w-16">Qty</th>
                  <th className="text-right pb-2 font-medium w-28">Unit Price</th>
                  <th className="text-right pb-2 font-medium w-28">Amount</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-800/60">
                {(inv.lineItems as any[]).map((line, i) => (
                  <tr key={i} className="text-stone-200">
                    <td className="py-2.5 pr-4">{line.description || <span className="text-stone-600 italic">—</span>}</td>
                    <td className="py-2.5 text-right tabular-nums text-stone-400">{line.qty}</td>
                    <td className="py-2.5 text-right tabular-nums">{fmt.money(line.unitPrice, inv.currency)}</td>
                    <td className="py-2.5 text-right tabular-nums font-medium">{fmt.money(line.amount, inv.currency)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot className="border-t border-stone-700">
                <tr>
                  <td colSpan={3} className="pt-3 text-right text-xs text-stone-500 pr-4">Subtotal</td>
                  <td className="pt-3 text-right tabular-nums font-semibold text-white">{fmt.money(inv.amount, inv.currency)}</td>
                </tr>
                {inv.taxAmount > 0 && (
                  <tr>
                    <td colSpan={3} className="py-1 text-right text-xs text-stone-500 pr-4">Tax</td>
                    <td className="py-1 text-right tabular-nums text-stone-300">{fmt.money(inv.taxAmount, inv.currency)}</td>
                  </tr>
                )}
                <tr>
                  <td colSpan={3} className="pt-1 text-right text-xs font-semibold text-stone-300 pr-4">Total</td>
                  <td className="pt-1 text-right tabular-nums font-bold text-emerald-400">{fmt.money(inv.total, inv.currency)}</td>
                </tr>
              </tfoot>
            </table>
          )}
        </Card>
      )}

      {tab === "comms" && (
        <Timeline communications={invComms} onAddNote={null} onReply={(rc: any) => setReplyContext(rc)} />
      )}

      {tab === "tasks" && (
        <div>
          <div className="flex items-center justify-between mb-3">
            <div className="text-sm text-stone-500">{invTasks.filter(t => !t.completed).length} open</div>
            <Button size="sm" icon={CheckSquare} onClick={() => setShowTask(true)}>Add task</Button>
          </div>
          <TasksList tasks={invTasks} />
        </div>
      )}

      </div>
      </div>

      <Modal open={confirmDelete} onClose={() => setConfirmDelete(false)} center size="sm" title="Delete this invoice?"
        footer={<>
          <Button variant="secondary" onClick={() => setConfirmDelete(false)}>Cancel</Button>
          <Button variant="danger" icon={Trash2} onClick={handleDelete} disabled={deleting}>{deleting ? "Deleting…" : "Delete invoice"}</Button>
        </>}>
        <div className="px-5 py-4 text-[13px] text-stone-300">
          Invoice {inv.invoiceNumber} will be removed from the app. This cannot be undone.
        </div>
      </Modal>

      {showCompose && (
        <SendInvoicesModal
          rows={[{
            inv,
            custId: inv.customerId,
            custName: customers.find((c: any) => c.id === inv.customerId)?.name ?? "Customer",
            projName: projects.find((p: any) => p.id === inv.projectId)?.name ?? null,
            bal: Number(inv.qboBalance ?? inv.xeroBalance ?? Math.max(0, (inv.total ?? 0) - (inv.paid ?? 0))),
            days: daysOverdue(inv.dueDate),
            email: resolvedEmail,
          }]}
          ccy={inv.currency ?? "EUR"}
          orgName={orgSettings?.displayName ?? orgSettings?.name}
          logoUrl={orgSettings?.logoUrl}
          onClose={() => setShowCompose(false)}
          onSent={() => { setShowCompose(false); refresh(); }}
          toast={toast}
        />
      )}
      {replyContext && (
        <EmailComposer
          context={{ customerId: replyContext.customerId, invoiceId: replyContext.invoiceId, projectId: replyContext.projectId, replyTo: replyContext }}
          onClose={() => setReplyContext(null)}
        />
      )}
      {showPay && <PaymentModal invoice={inv} onClose={() => setShowPay(false)} />}
      {showDispute && <DisputeModal invoice={inv} onClose={() => setShowDispute(false)} />}
      {showPromise && <PromiseModal invoice={inv} onClose={() => setShowPromise(false)} />}
      {showTask && <TaskModal invoiceId={inv.id} customerId={inv.customerId} onClose={() => setShowTask(false)} />}
    </div>
  );
}
