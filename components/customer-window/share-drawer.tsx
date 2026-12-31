"use client";

/** Give a customer their own page: copy the link, send it by WhatsApp or email, make a new one, or switch it off. */

import { useCallback, useEffect, useState } from "react";
import { Copy, ExternalLink, Mail, MessageCircle, MessageSquare, RotateCcw, XCircle } from "lucide-react";
import { Button } from "@/components/ui";
import { Drawer, Field, Section, SelectField, controlInset, t } from "@/components/form-kit";
import { MessagesDrawer } from "@/components/customer-window/messages-drawer";
import { askConfirm } from "@/lib/dialogs";
import { formatDateShort } from "@/lib/format";
import type { windowState } from "@/lib/dyeing/customer-window-server";

type State = Awaited<ReturnType<typeof windowState>>;

export function CustomerWindowDrawer({ partyId: given, onClose }: { partyId?: string; onClose: () => void }) {
  const [parties, setParties] = useState<{ id: string; name: string }[]>([]);
  const [partyId, setPartyId] = useState(given ?? "");
  const [s, setS] = useState<State | null>(null);
  const [mail, setMail] = useState({ to: "", note: "" });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [done, setDone] = useState("");
  const [talking, setTalking] = useState(false);

  useEffect(() => {
    if (given) return;
    fetch("/api/customers").then(r => (r.ok ? r.json() : Promise.reject())).then((d: { id: string; name: string }[]) => setParties([...d].sort((a, b) => a.name.localeCompare(b.name)))).catch(() => setErr("Could not load the customers."));
  }, [given]);
  const load = useCallback(async () => {
    setS(null); setErr(""); setDone("");
    if (!partyId) return;
    const r = await fetch(`/api/customer-stock/windows?partyId=${partyId}`).catch(() => null), d = await r?.json().catch(() => null);
    if (!r?.ok || !d?.partyId) return setErr(d?.error || "Could not load this customer's page.");
    if (d.partyId === partyId) { setS(d); setMail({ to: d.email ?? "", note: "" }); }
  }, [partyId]);
  useEffect(() => { load(); }, [load]);

  async function call(method: string, path: string, body: object | undefined, message: string) {
    setBusy(true); setErr(""); setDone("");
    const r = await fetch(`/api/customer-stock/windows/${partyId}${path}`, { method, headers: { "Content-Type": "application/json" }, body: body && JSON.stringify(body) }).catch(() => null);
    const d = await r?.json().catch(() => null);
    setBusy(false);
    if (!r?.ok) return setErr(d?.error || "That did not work. Try again.");
    setS(d.state ?? d); setDone(message);
  }
  const w = s?.window, live = !!w?.live && !!w.url;
  async function copy() {
    try { await navigator.clipboard.writeText(w!.url!); setDone("Link copied."); setErr(""); } catch { setErr("Could not copy it. Select the link and copy it by hand."); }
  }
  if (talking) return <MessagesDrawer partyId={partyId} onClose={() => setTalking(false)} />;
  return (
    <Drawer title="Customer window" size="lg" onClose={onClose} subtitle="A private page where the customer follows their orders. No password.">
      <div className="space-y-6">
        {!given && <Field label="Customer" required><SelectField inset value={partyId} onChange={e => setPartyId(e.target.value)}><option value="">Choose…</option>{parties.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</SelectField></Field>}
        {given && s && <p className="text-[15px] font-semibold text-stone-100">{s.partyName}</p>}
        <div aria-live="polite">{err && <p role="alert" className="text-[13px] text-rose-400">{err}</p>}{done && <p className="text-[13px] text-emerald-400">{done}</p>}</div>
        <div className="grid gap-3 sm:grid-cols-2 text-[13px]">
          <div className="rounded-lg border border-stone-800 px-3 py-2.5"><p className="font-semibold text-stone-100">They see</p><p className="text-stone-300">Their orders by colour, lab dips you sent, colours they approved, passed test reports and delivery papers. They can write to you there.</p></div>
          <div className="rounded-lg border border-stone-800 px-3 py-2.5"><p className="font-semibold text-stone-100">They never see</p><p className="text-stone-300">Formulas, prices, machines, your notes, failed tests or any other customer.</p></div>
        </div>
        {s && !live && (
          <div className="space-y-2">
            {w && <p className={`text-[13px] ${w.live ? "text-stone-300" : "text-amber-400"}`}>{w.live ? `Their page is open until ${formatDateShort(w.expiresAt.slice(0, 10))}. ${w.lastOpenedAt ? `Last opened ${formatDateShort(new Date(w.lastOpenedAt))}.` : "Not opened yet."}` : "Their link has run out. Opening the page again makes a new link, so send it to them."}</p>}
            <Button disabled={busy} onClick={() => call("POST", "", {}, w?.live ? "" : "The page is open. Send them the link.")}>{w?.live ? "Show their link" : w ? "Open it again" : "Open their page"}</Button>
          </div>
        )}
        {s && live && <>
          <Section title="Their link" desc={`Works until ${formatDateShort(w!.expiresAt.slice(0, 10))}. ${w!.lastOpenedAt ? `Last opened ${formatDateShort(new Date(w!.lastOpenedAt))}.` : "Not opened yet."}`}>
            <div className="space-y-3">
              <input readOnly aria-label="Their link" className={controlInset} value={w!.url!} onFocus={e => e.target.select()} />
              <div className="flex flex-wrap gap-2">
                <Button icon={Copy} onClick={copy}>Copy the link</Button>
                <a className={linkButton} href={`https://wa.me/?text=${encodeURIComponent(`Follow your orders with us and answer lab dips here: ${w!.url!}`)}`} target="_blank" rel="noopener noreferrer"><MessageCircle size={14} /> Send by WhatsApp</a>
                <a className={linkButton} href={w!.url!} target="_blank" rel="noopener noreferrer"><ExternalLink size={14} /> See what they see</a>
                <Button variant="secondary" icon={MessageSquare} onClick={() => setTalking(true)}>Messages</Button>
              </div>
            </div>
          </Section>
          <Section title="Send by email" desc="From your organisation's own mailbox.">
            <div className="space-y-3">
              <Field label="To"><input className={controlInset} value={mail.to} onChange={e => setMail(m => ({ ...m, to: e.target.value }))} placeholder="name@company.com" /></Field>
              <Field label="Message (if needed)"><textarea rows={2} className={`${controlInset} h-auto py-2`} value={mail.note} onChange={e => setMail(m => ({ ...m, note: e.target.value }))} /></Field>
              <Button variant="secondary" icon={Mail} disabled={busy || !mail.to.trim()} onClick={() => call("POST", "/send", mail, `Sent to ${mail.to}.`)}>Send the email</Button>
            </div>
          </Section>
          <Section title="If the link reached the wrong person" desc="Anyone who has the link can open the page.">
            <div className="flex flex-wrap gap-2">
              <Button variant="secondary" icon={RotateCcw} disabled={busy} onClick={async () => { if (await askConfirm("Make a new link? The old one stops working at once, so send them the new one.")) call("POST", "", { fresh: true }, "The old link no longer works. Send them the new one."); }}>Make a new link</Button>
              <Button variant="secondary" icon={XCircle} disabled={busy} onClick={async () => { if (await askConfirm("Switch this page off? The customer can no longer open it.")) call("DELETE", "", undefined, "The page is switched off."); }}>Switch it off</Button>
            </div>
          </Section>
        </>}
        {partyId && !s && !err && <p className={t.secondary}>Loading…</p>}
      </div>
    </Drawer>
  );
}
const linkButton = "inline-flex items-center gap-1.5 h-9 px-3 rounded-md text-[13px] font-semibold ring-1 ring-stone-700 bg-stone-800 text-stone-200 hover:text-stone-100";
