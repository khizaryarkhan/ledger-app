"use client";

/** The right-hand panel: what to do next, what can be collected, the invoices
 *  (tick to include them in an email), the people, and the track record. */

import { ArrowLeft, Send } from "lucide-react";
import { fmt, formatDateShort } from "@/lib/format";
import { classifyInvoice, sumMoney, type InvoiceClass, type Money, type WorkspaceCustomer } from "@/lib/workspace-queue";

const CLASS_LABEL: Partial<Record<InvoiceClass, string>> = {
  disputed: "Disputed", committed: "Committed", owner: "With a colleague", held: "Held", notdue: "Not due yet",
};

function MoneyText({ m }: { m: Money }) {
  const e = Object.entries(m).filter(([, v]) => v > 0);
  if (!e.length) return <>{fmt.money(0, "EUR")}</>;
  return <>{e.map(([c, v], i) => <span key={c}>{i > 0 && " · "}{fmt.money(v, c)}</span>)}</>;
}

export function DetailsPanel({ c, today, ticked, onToggle, flashId, contacts, record, onWriteEmail, onBack }: {
  c: WorkspaceCustomer; today: string;
  ticked: Set<string>; onToggle: (invoiceId: string) => void; flashId: string | null;
  contacts: { id: string; name: string; email?: string | null; role?: string | null }[];
  record: { kept: number; broken: number; active: number };
  onWriteEmail: () => void; onBack: () => void;
}) {
  const decided = record.kept + record.broken;
  const next = c.section === "now"
    ? { big: c.top.label, small: c.top.detail || "" }
    : { big: c.wake?.date ? `Back ${formatDateShort(c.wake.date)}${c.wake.date === today ? " (today)" : ""}` : c.wake?.why ?? "Nothing to do right now", small: c.wake?.date ? c.wake.why : "" };
  return (
    <div className="p-4 grid gap-5 content-start">
      <button onClick={onBack} className="xl:hidden justify-self-start inline-flex items-center gap-1.5 text-[13px] text-stone-400 hover:text-white"><ArrowLeft size={14} /> Back to the conversation</button>
      <section>
        <h3 className="text-[12px] font-semibold text-stone-300 uppercase tracking-wider mb-2">Next step</h3>
        <div className="rounded-lg border border-stone-800 bg-stone-900 p-3">
          <div className="text-[15px] font-semibold text-white">{next.big}</div>
          {next.small && <p className="text-[13px] text-stone-400 mt-0.5">{next.small}</p>}
          {c.section === "now" && (
            <button onClick={onWriteEmail} className="mt-2.5 inline-flex items-center gap-1.5 h-8 px-3 rounded-md text-[12px] font-medium bg-primary text-white"><Send size={12} /> Write an email</button>
          )}
        </div>
      </section>
      <section className="grid grid-cols-2 gap-2">
        <div className="rounded-lg border border-stone-800 p-2.5" title="Overdue, not disputed, not committed, not with a colleague">
          <div className="text-[12px] text-stone-400">You can collect</div>
          <div className={`text-[15px] font-semibold tabular-nums ${sumMoney(c.ci.coll) > 0 ? "text-emerald-400" : "text-stone-400"}`}><MoneyText m={c.ci.coll} /></div>
        </div>
        <div className="rounded-lg border border-stone-800 p-2.5" title="Chasing this now would not help">
          <div className="text-[12px] text-stone-400">Blocked</div>
          <div className={`text-[15px] font-semibold tabular-nums ${sumMoney(c.ci.blocked) > 0 ? "text-amber-400" : "text-stone-400"}`}><MoneyText m={c.ci.blocked} /></div>
        </div>
      </section>
      <section>
        <h3 className="text-[12px] font-semibold text-stone-300 uppercase tracking-wider mb-2">Invoices</h3>
        <ul className="divide-y divide-stone-800 rounded-lg border border-stone-800">
          {c.items.map(({ inv }) => {
            const cls = classifyInvoice(inv, today);
            const tag = !inv.email ? "No email" : CLASS_LABEL[cls];
            const recent = inv.daysSinceChase != null && inv.daysSinceChase < 7 ? (inv.daysSinceChase === 0 ? "Chased today" : `Chased ${inv.daysSinceChase}d ago`) : null;
            return (
              <li key={inv.id} id={`inbox-inv-${inv.id}`} className={`px-3 py-2 ${flashId === inv.id ? "bg-sky-500/15" : ""}`}>
                <label className={`grid grid-cols-[auto_1fr_auto] gap-x-2.5 items-center ${inv.email ? "cursor-pointer" : "opacity-60"}`}>
                  <input type="checkbox" className="accent-emerald-500" disabled={!inv.email} checked={ticked.has(inv.id) && !!inv.email} onChange={() => onToggle(inv.id)} aria-label={`Include ${inv.invoiceNumber || "invoice"}`} />
                  <span className="text-[13px] font-medium text-white">#{inv.invoiceNumber || "—"} {tag && <span className="text-[11px] font-semibold text-amber-400 ml-1">{tag}</span>}{recent && <span className="text-[11px] font-semibold text-sky-400 ml-1">{recent}</span>}</span>
                  <span className="text-[13px] tabular-nums text-white">{fmt.money(inv.bal, inv.currency)}</span>
                  <span />
                  <span className="col-span-2 text-[12px] text-stone-400">{inv.projName ? `${inv.projName} · ` : ""}{inv.days > 0 ? `${inv.days} days over` : inv.dueDate ? `Due ${formatDateShort(inv.dueDate)}` : "Not due"}</span>
                </label>
              </li>
            );
          })}
        </ul>
      </section>
      <section>
        <h3 className="text-[12px] font-semibold text-stone-300 uppercase tracking-wider mb-2">People</h3>
        {contacts.length === 0 ? <p className="text-[13px] text-stone-400">No contacts on file. Add one from the customer page.</p> : (
          <ul className="grid gap-2">
            {contacts.map(p => (
              <li key={p.id} className="text-[13px]">
                <div className="text-white">{p.name}</div>
                <div className="text-[12px] text-stone-400 break-all">{[p.role, p.email].filter(Boolean).join(" · ")}</div>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section>
        <h3 className="text-[12px] font-semibold text-stone-300 uppercase tracking-wider mb-2">Track record</h3>
        <p className="text-[13px] text-stone-300">
          {decided > 0 ? <><span className="font-semibold text-white">{record.kept} of {decided}</span> commitments kept</> : "No commitments settled yet"}
          {record.active > 0 && <span className="text-stone-400"> · {record.active} waiting on a date</span>}
        </p>
      </section>
    </div>
  );
}
