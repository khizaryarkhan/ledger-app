"use client";

/** "Email the customer", beside something they should know of. Ticked by itself only for a customer who already has a page and an address. */

import { useEffect, useState } from "react";
import { controlInset } from "@/components/form-kit";
import type { windowState } from "@/lib/dyeing/customer-window-server";

/** `value`: the address to write to, or null for no email. Shows nothing to somebody who may not share a customer's page. */
export function TellCustomer({ partyId, value, onChange, label }: { partyId: string; value: string | null; onChange: (to: string | null) => void; label: string }) {
  const [state, setState] = useState<Awaited<ReturnType<typeof windowState>> | null>(null);
  useEffect(() => {
    let here = true;
    fetch(`/api/customer-stock/windows?partyId=${partyId}`).then(r => (r.ok ? r.json() : null)).catch(() => null).then(d => {
      if (!here || !d?.partyId) return;
      setState(d);
      if (d.window?.live && d.email) onChange(d.email);
    });
    return () => { here = false; };
  }, [partyId]);   // eslint-disable-line react-hooks/exhaustive-deps
  if (!state) return null;
  return (
    <div className="space-y-2">
      <label className="flex items-center gap-2 text-[13px] text-stone-200"><input type="checkbox" checked={value !== null} onChange={e => onChange(e.target.checked ? state.email : null)} /> {label}</label>
      {value !== null && <>
        <input aria-label="Their email address" className={controlInset} value={value} onChange={e => onChange(e.target.value)} placeholder="name@company.com" />
        {!state.window?.live && <p className="text-[12px] text-amber-400">This also opens their private page, where they see all their orders with you.</p>}
      </>}
    </div>
  );
}
/** What to add to a message when the email that went with it failed. */
export const mailNote = (d: { emailed?: boolean; emailError?: string | null } | null) => (d?.emailError ? ` The email was not sent: ${d.emailError}` : d?.emailed ? " The customer was emailed." : "");
