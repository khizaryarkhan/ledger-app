"use client";

/**
 * Email History: every email that went out, one row each, with who it went to,
 * the reference it carries, which customer and project it was about, which
 * invoices were on it and what was included. Failed sends sit in the same list.
 * Click a row for the whole email. Read-only; the data is `lib/email-history`.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { ExternalLink } from "lucide-react";
import { ListPage, ListPageHeader, listTable, listRow, listCell } from "@/components/list-view";
import { ListSearch, ListExportButton, exportRowsToExcel } from "@/components/list-chrome";
import { SelectField, Drawer, tableHead } from "@/components/form-kit";
import { fmt, formatDateShort } from "@/lib/format";
import { localDay } from "@/lib/conversation-thread";
import { filterEmails, summarise, INCLUDED_LABEL, type EmailRecord } from "@/lib/email-history";

const PERIODS: [number, string][] = [[7, "Last 7 days"], [30, "Last 30 days"], [90, "Last 90 days"], [365, "Last 12 months"]];
const PAGE = 200;

const timeOf = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
const whenOf = (iso: string) => `${formatDateShort(localDay(iso))} ${timeOf(iso)}`;

function money(e: EmailRecord): string {
  const by: Record<string, number> = {};
  e.invoices.forEach(i => { if (i.total != null) by[i.currency || "EUR"] = (by[i.currency || "EUR"] ?? 0) + i.total; });
  const parts = Object.entries(by).map(([c, v]) => fmt.money(v, c));
  return parts.length ? parts.join(" · ") : "";
}
const invoiceList = (e: EmailRecord, max = 3) =>
  e.invoices.length ? e.invoices.slice(0, max).map(i => `#${i.number}`).join(", ") + (e.invoices.length > max ? ` +${e.invoices.length - max}` : "") : "";

function Included({ e }: { e: EmailRecord }) {
  if (e.status === "failed") return <span className="text-stone-500">—</span>;
  if (e.included === null) return <span className="text-stone-500" title="Sent before this was recorded">Not recorded</span>;
  if (e.included.length === 0) return <span className="text-stone-400">Message only</span>;
  return <span className="text-stone-300">{e.included.map(k => INCLUDED_LABEL[k]).join(" · ")}</span>;
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <div className="text-[12px] text-stone-400 mb-0.5">{label}</div>
      <div className="text-[13px] text-white break-words">{children}</div>
    </div>
  );
}

function Detail({ e, onClose }: { e: EmailRecord; onClose: () => void }) {
  const total = money(e);
  return (
    <Drawer title={e.customerName} onClose={onClose} size="lg"
      subtitle={<>{whenOf(e.at)}{e.ref ? <> · Ref <span className="font-mono">{e.ref}</span></> : null}</>}
      footer={
        <div className="flex items-center gap-2 w-full">
          {e.customerId && (
            <Link href={`/conversations?customer=${e.customerId}`} className="inline-flex items-center gap-1.5 text-[13px] font-medium text-emerald-400 hover:text-emerald-300">
              Open the conversation <ExternalLink size={12} />
            </Link>
          )}
          <div className="flex-1" />
          <button onClick={onClose} className="px-4 py-2 text-[13px] font-medium text-stone-300 hover:text-white">Close</button>
        </div>
      }>
      <div className="grid gap-4">
        {e.status === "failed" && (
          <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2.5 text-[13px] text-amber-200">
            <div className="font-semibold text-amber-300">This email was not sent</div>
            <div className="mt-0.5">{e.error}</div>
          </div>
        )}
        <Field label="To">{e.to.length ? e.to.map(a => <div key={a}>{a}</div>) : <span className="text-stone-500">No recipient</span>}</Field>
        <Field label="CC">
          {e.cc.length ? e.cc.map(a => <div key={a}>{a}</div>)
            : e.status === "failed" || !e.ccRecorded ? <span className="text-stone-500">Not recorded</span> : <span className="text-stone-400">Nobody</span>}
        </Field>
        {e.status === "sent" && <Field label="Subject">{e.subject || <span className="text-stone-500">—</span>}</Field>}
        {e.status === "sent" && (
          <Field label="Message">
            {e.intro ? <div className="whitespace-pre-wrap rounded-lg bg-stone-950 ring-1 ring-stone-800 px-3 py-2">{e.intro}</div> : <span className="text-stone-500">—</span>}
            <div className="text-[12px] text-stone-500 mt-1">The invoice table and portal button are added below this text in the email itself.</div>
          </Field>
        )}
        <Field label="Included"><Included e={e} /></Field>
        {e.projects.length > 0 && <Field label={e.projects.length === 1 ? "Project" : "Projects"}>{e.projects.map(p => <div key={p.id}>{p.name}</div>)}</Field>}
        {e.invoices.length > 0 ? (
          <div>
            <div className="text-[12px] text-stone-400 mb-1">Invoices on this email ({e.invoices.length}{total ? ` · ${total}` : ""})</div>
            <ul className="divide-y divide-stone-800 rounded-lg border border-stone-800">
              {e.invoices.map(i => (
                <li key={i.id} className="flex items-center justify-between gap-3 px-3 py-2 text-[13px]">
                  <span className="min-w-0">
                    <Link href={`/invoices/${i.id}`} className="font-medium text-white hover:underline">#{i.number}</Link>
                    {i.projectName && <span className="block text-[12px] text-stone-400 truncate">{i.projectName}</span>}
                  </span>
                  <span className="tabular-nums text-stone-200">{i.total != null ? fmt.money(i.total, i.currency || "EUR") : ""}</span>
                </li>
              ))}
            </ul>
            <div className="text-[12px] text-stone-500 mt-1">Amounts are the invoice totals, not what is still owed.</div>
          </div>
        ) : e.invoiceCount > 0 ? <Field label="Invoices">{e.invoiceCount} invoice{e.invoiceCount === 1 ? "" : "s"}</Field> : null}
        <Field label="Sent by">{e.sentBy || <span className="text-stone-500">Not recorded</span>}</Field>
        {e.messageId && <Field label="Message ID"><span className="font-mono text-[12px] text-stone-400 break-all">{e.messageId}</span></Field>}
      </div>
    </Drawer>
  );
}

export function EmailHistory() {
  const [days, setDays] = useState(90);
  const [q, setQ] = useState("");
  const [status, setStatus] = useState<"all" | "sent" | "failed">("all");
  const [data, setData] = useState<{ emails: EmailRecord[]; truncated: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<EmailRecord | null>(null);
  const [shown, setShown] = useState(PAGE);
  const [job, setJob] = useState<string | null | undefined>(undefined); // undefined = URL not read yet

  useEffect(() => { setJob(new URLSearchParams(window.location.search).get("job")); }, []);

  const load = useCallback(async () => {
    if (job === undefined) return;
    setError(null);
    try {
      const r = await fetch(`/api/email-history?days=${days}${job ? `&job=${encodeURIComponent(job)}` : ""}`);
      if (!r.ok) throw new Error("Could not load the email history");
      setData(await r.json());
    } catch (e: any) { setError(e?.message || "Could not load the email history"); }
  }, [days, job]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { setShown(PAGE); }, [q, status, days]);

  const filtered = useMemo(() => filterEmails(data?.emails ?? [], { q, status }), [data, q, status]);
  const sum = useMemo(() => summarise(filtered), [filtered]);

  async function exportExcel() {
    await exportRowsToExcel({
      rows: filtered, sheet: "Email history", filename: `email-history-${localDay(new Date().toISOString())}.xlsx`,
      columns: [
        { header: "Sent", value: e => `${localDay(e.at)} ${timeOf(e.at)}`, width: 18 },
        { header: "Status", value: e => (e.status === "sent" ? "Sent" : "Failed"), width: 8 },
        { header: "Customer", value: e => e.customerName, width: 30 },
        { header: "Projects", value: e => e.projects.map(p => p.name).join("; "), width: 30 },
        { header: "To", value: e => e.to.join("; "), width: 34 },
        { header: "CC", value: e => (e.ccRecorded ? e.cc.join("; ") : "not recorded"), width: 28 },
        { header: "Reference", value: e => e.ref ?? "", width: 18 },
        { header: "Subject", value: e => e.subject, width: 36 },
        { header: "Invoices", value: e => e.invoices.map(i => i.number).join("; "), width: 26 },
        { header: "Invoice count", value: e => e.invoiceCount },
        { header: "Invoice total", value: e => money(e), width: 18 },
        { header: "Included", value: e => (e.included === null ? "not recorded" : e.included.map(k => INCLUDED_LABEL[k]).join("; ")), width: 26 },
        { header: "Sent by", value: e => e.sentBy ?? "", width: 20 },
        { header: "Error", value: e => e.error ?? "", width: 40 },
      ],
    });
  }

  return (
    <ListPage>
      <ListPageHeader title="Email History"
        subtitle={job ? "The emails from one send run." : "Every invoice email that went out: who it went to, its reference, and what was on it."}>
        <ListSearch value={q} onChange={setQ} placeholder="Search customer, project, recipient, reference or invoice" />
        <div className="w-40"><SelectField value={days} onChange={e => setDays(Number(e.target.value))} aria-label="Period" className="h-8 text-[12px]">
          {PERIODS.map(([d, l]) => <option key={d} value={d}>{l}</option>)}
        </SelectField></div>
        <div className="w-32"><SelectField value={status} onChange={e => setStatus(e.target.value as any)} aria-label="Status" className="h-8 text-[12px]">
          <option value="all">All emails</option><option value="sent">Sent</option><option value="failed">Failed</option>
        </SelectField></div>
        <ListExportButton onClick={exportExcel} disabled={!filtered.length} />
      </ListPageHeader>

      <div className="px-6 py-2 border-b border-stone-800 text-[12px] text-stone-400 flex flex-wrap gap-x-4 gap-y-1">
        {data ? (<>
          <span><span className="font-semibold text-white tabular-nums">{sum.emails}</span> email{sum.emails === 1 ? "" : "s"} sent</span>
          <span><span className="font-semibold text-white tabular-nums">{sum.customers}</span> customer{sum.customers === 1 ? "" : "s"}</span>
          <span><span className="font-semibold text-white tabular-nums">{sum.invoices}</span> invoice{sum.invoices === 1 ? "" : "s"}</span>
          {sum.failed > 0 && <span className="text-amber-400 font-semibold">{sum.failed} failed</span>}
          {job && <Link href="/email-history" className="underline text-stone-300">Show every email</Link>}
        </>) : <span>Loading…</span>}
      </div>

      <div className="flex-1 overflow-y-auto px-6 py-4">
        {error && <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-[13px] text-amber-200 mb-3">{error}</div>}
        {data?.truncated && <div className="rounded-lg border border-stone-700 bg-stone-900 px-3 py-2 text-[12px] text-stone-300 mb-3">Showing the most recent part of a very large history. Choose a shorter period to see everything in it.</div>}
        {data && filtered.length === 0 ? (
          <div className="py-16 text-center text-[13px] text-stone-400">
            <div className="text-white font-semibold text-[15px]">{data.emails.length ? "No emails match" : "No emails in this period"}</div>
            {data.emails.length ? "Try a different search or filter." : "Emails sent from the Board, an invoice or the Customer Inbox appear here."}
          </div>
        ) : data && (
          <div className="rounded-lg border border-stone-800 overflow-x-auto">
            <table className={`${listTable} min-w-[1100px]`}>
              <thead>
                <tr className={`${tableHead} text-left bg-stone-950`}>
                  {["Sent", "Customer / project", "To", "Reference", "Invoices", "Invoice total", "Included", "Sent by", "Status"].map(h => (
                    <th key={h} className={`px-2 py-2 whitespace-nowrap ${h === "Invoice total" ? "text-right" : ""} ${h === "Sent" ? "pl-4" : ""}`}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {filtered.slice(0, shown).map(e => {
                  const failed = e.status === "failed";
                  return (
                    <tr key={e.key} onClick={() => setOpen(e)} className={`${listRow()} cursor-pointer align-top`} style={{ height: "auto" }}>
                      <td className={`${listCell} pl-4 whitespace-nowrap`}>
                        <div className="text-white">{formatDateShort(localDay(e.at))}</div>
                        <div className="text-[12px] text-stone-400">{timeOf(e.at)}</div>
                      </td>
                      <td className={`${listCell} max-w-[260px]`}>
                        <div className="font-medium text-white truncate">{e.customerName}</div>
                        <div className="text-[12px] text-stone-400 truncate">{e.projects.length ? e.projects.map(p => p.name).join(", ") : "—"}</div>
                      </td>
                      <td className={`${listCell} max-w-[240px]`}>
                        <div className="text-stone-200 truncate" title={e.to.join(", ")}>{e.to[0] ?? "—"}{e.to.length > 1 ? ` +${e.to.length - 1}` : ""}</div>
                        {e.cc.length > 0 && <div className="text-[12px] text-stone-400 truncate" title={e.cc.join(", ")}>CC {e.cc[0]}{e.cc.length > 1 ? ` +${e.cc.length - 1}` : ""}</div>}
                      </td>
                      <td className={`${listCell} font-mono text-[12px] text-stone-300 whitespace-nowrap`}>{e.ref ?? "—"}</td>
                      <td className={`${listCell} max-w-[200px]`}>
                        <div className="text-white">{e.invoiceCount} invoice{e.invoiceCount === 1 ? "" : "s"}</div>
                        <div className="text-[12px] text-stone-400 truncate">{invoiceList(e)}</div>
                      </td>
                      <td className={`${listCell} text-right tabular-nums text-stone-200 whitespace-nowrap`}>{money(e) || "—"}</td>
                      <td className={`${listCell} text-[12px]`}><Included e={e} /></td>
                      <td className={`${listCell} text-stone-300 whitespace-nowrap`}>{e.sentBy ?? <span className="text-stone-500">—</span>}</td>
                      <td className={`${listCell} max-w-[220px]`}>
                        {failed ? (<><div className="font-semibold text-amber-400">Failed</div><div className="text-[12px] text-amber-400/90 line-clamp-2">{e.error}</div></>)
                          : <span className="text-stone-300">Sent</span>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {data && filtered.length > shown && (
          <div className="py-4 text-center">
            <button onClick={() => setShown(s => s + PAGE)} className="h-8 px-4 rounded-md text-[12px] font-medium bg-stone-800 ring-1 ring-stone-700 text-stone-200 hover:text-white">
              Show {Math.min(PAGE, filtered.length - shown)} more of {filtered.length - shown}
            </button>
          </div>
        )}
      </div>
      {open && <Detail e={open} onClose={() => setOpen(null)} />}
    </ListPage>
  );
}
