"use client";

/** The line customers read on a dyeing invoice. Two questions; saved through the same path as any item, as a service that is never stock or bought. */

import { useEffect, useState } from "react";
import { Drawer, DrawerFooter, Field, SelectField, controlInset } from "@/components/form-kit";
import { CREATE_NEW } from "@/components/create-new";
import { QuickAdd } from "@/components/quick-add";

type Account = { id: string; name: string; code?: string | null; type?: string | null; subtype?: string | null; status?: string | null; isHeader?: boolean };

export function ServiceDrawer({ onClose, onCreated }: { onClose: () => void; onCreated: (id: string) => void }) {
  const [name, setName] = useState("Dyeing charges");
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [incomeAccountId, setIncome] = useState("");
  const [adding, setAdding] = useState(false);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    fetch("/api/accounting/accounts").then(r => (r.ok ? r.json() : Promise.reject())).then((d: Account[]) => {
      const income = (Array.isArray(d) ? d : []).filter(a => (a.type === "Income" || a.type === "Other Income") && !a.isHeader && a.status !== "Inactive");
      setAccounts(income);
      // Chosen for them only when the chart has an account made for exactly this.
      const own = income.filter(a => a.subtype === "ServiceFeeIncome");
      if (own.length === 1) setIncome(x => x || own[0].id);
    }).catch(() => setErr("Could not load your accounts."));
  }, []);

  async function save() {
    if (!name.trim()) return setErr("Give it a name.");
    if (!incomeAccountId) return setErr("Choose the income account.");
    setSaving(true); setErr(null);
    try {
      const res = await fetch("/api/inventory/items", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: name.trim(), productType: "Service", incomeAccountId, canBeSold: true, canBePurchased: false }) });
      const d = await res.json().catch(() => ({}));
      if (!res.ok || !d?.id) throw new Error(d?.error || "Could not save.");
      onCreated(d.id);
    } catch (e) { setErr(e instanceof Error ? e.message : "Could not save."); } finally { setSaving(false); }
  }

  return (
    <>
      <Drawer title="New service" elevated onClose={onClose} subtitle="What you charge for. You bill the work, never the fabric."
        footer={<DrawerFooter saving={saving} onClose={onClose} onSave={save} saveLabel="Save" err={err} />}>
        <div className="space-y-4">
          <Field label="Name on the invoice" required><input className={controlInset} value={name} onChange={e => setName(e.target.value)} /></Field>
          <Field label="Income account" required hint="Such as Dyeing income">
            <SelectField inset value={incomeAccountId} onChange={e => (e.target.value === CREATE_NEW ? setAdding(true) : setIncome(e.target.value))}>
              <option value="">Choose…</option>
              {accounts.map(a => <option key={a.id} value={a.id}>{[a.code, a.name].filter(Boolean).join(" · ")}</option>)}
              <option value={CREATE_NEW}>+ Add new income account…</option>
            </SelectField>
          </Field>
        </div>
      </Drawer>
      {adding && <QuickAdd kind="account-income" onClose={() => setAdding(false)} onCreated={row => { setAdding(false); if (row?.id) { setAccounts(a => [...a, row]); setIncome(row.id); } }} />}
    </>
  );
}
