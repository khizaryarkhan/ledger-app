"use client";

/** Admin settings for receiving: the weight difference limit, per-process limits and each exporter's wastage basis. */

import { useEffect, useState } from "react";
import { Drawer, DrawerFooter, Field, SelectField, controlInset } from "@/components/form-kit";
import { PROCESSES } from "@/lib/dyeing/receiving";
import { APPROVAL_RULES, APPROVAL_RULE_LABELS, ruleOf, type ApprovalRule } from "@/lib/dyeing/approval-gate";

type Row = { lossPct: string; maxShortenPct: string; maxLengthenPct: string };
const blank: Row = { lossPct: "", maxShortenPct: "", maxLengthenPct: "" };
const COLS: [keyof Row, string][] = [["lossPct", "Weight loss %"], ["maxShortenPct", "Max shorten %"], ["maxLengthenPct", "Max lengthen %"]];

export function ReceivingSettingsDrawer({ onClose, onDone }: { onClose: () => void; onDone: (message: string) => void }) {
  const [limit, setLimit] = useState("");
  const [rows, setRows] = useState<Record<string, Row>>({});
  const [parties, setParties] = useState<{ id: string; name: string }[]>([]);
  const [partyId, setPartyId] = useState("");
  const [basis, setBasis] = useState("received");
  const [loaded, setLoaded] = useState(false);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [labDips, setLabDips] = useState<string[]>([]);
  const [leadDays, setLeadDays] = useState("2");
  const [gsmTol, setGsmTol] = useState("");
  const [rule, setRule] = useState<ApprovalRule>("off");

  useEffect(() => {
    fetch("/api/customer-stock/receiving-options").then(r => r.json()).then(d => {
      if (d?.weightLimitPct == null) return setErr(d?.error || "Could not load the settings.");
      setLimit(String(d.weightLimitPct));
      setLabDips(d.labDipProcesses ?? []); setRule(ruleOf(d.approvalRule)); setLeadDays(String(d.chemLeadDays ?? 2)); setGsmTol(d.gsmTolerancePct == null ? "" : String(d.gsmTolerancePct));
      setRows(Object.fromEntries(Object.entries(d.processes as Record<string, any>).map(([k, v]) => [k, { lossPct: String(v.lossPct), maxShortenPct: String(v.maxShortenPct), maxLengthenPct: String(v.maxLengthenPct) }])));
      setLoaded(true);
    }).catch(() => setErr("Could not load the settings."));
    fetch("/api/customers").then(r => r.json()).then(d => setParties(Array.isArray(d) ? d.map((p: any) => ({ id: p.id, name: p.name })) : [])).catch(() => {});
  }, []);
  useEffect(() => {
    if (!partyId) return;
    fetch(`/api/customer-stock/receiving-options?partyId=${partyId}`).then(r => r.json()).then(d => setBasis(d?.wastageBasis ?? "received")).catch(() => {});
  }, [partyId]);

  async function save() {
    setSaving(true); setErr(null);
    try {
      const res = await fetch("/api/customer-stock/receiving-settings", {
        method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ weightLimitPct: limit, labDipProcesses: labDips, approvalRule: rule, chemLeadDays: Number(leadDays), gsmTolerancePct: gsmTol, processes: PROCESSES.map(p => ({ process: p, ...(rows[p] ?? blank) })), ...(partyId ? { partyId, wastageBasis: basis } : {}) }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error || "Could not save the settings");
      onDone("Receiving settings saved.");
    } catch (e: any) { setErr(e.message); } finally { setSaving(false); }
  }

  return (
    <Drawer title="Receiving settings" size="xl" onClose={onClose}
      footer={<DrawerFooter saving={saving} onClose={onClose} onSave={save} saveLabel="Save settings" err={err} saveDisabled={!loaded} />}>
      <div className="space-y-5">
        <Field label="Processes that need an approved lab dip" hint="Dyeing cannot start while the dip is pending. Sample runs are never held.">
          <div className="flex flex-wrap gap-1.5">
            {PROCESSES.map(p => (
              <button key={p} type="button" aria-pressed={labDips.includes(p)} onClick={() => setLabDips(x => (x.includes(p) ? x.filter(y => y !== p) : [...x, p]))}
                className={labDips.includes(p) ? "rounded-md px-2 py-1 text-[12px] ring-1 ring-stone-500 bg-stone-700 text-stone-100" : "rounded-md px-2 py-1 text-[12px] ring-1 ring-stone-700 text-stone-400"}>{p}</button>
            ))}
          </div>
        </Field>
        <Field label="Bulk fabric with no approved colour" hint="For the processes above. A colour counts as approved when a colour approval covers the fabric, or the customer order says so.">
          <SelectField inset value={rule} onChange={e => setRule(ruleOf(e.target.value))}>{APPROVAL_RULES.map(r => <option key={r} value={r}>{APPROVAL_RULE_LABELS[r]}</option>)}</SelectField>
        </Field>
        <Field label="Check dyes and chemicals this many days ahead" className="max-w-xs"><input inputMode="numeric" className={controlInset} value={leadDays} onChange={e => setLeadDays(e.target.value)} /></Field>
        <Field label="GSM tolerance %" hint="A measured GSM further off than this suggests a Hold. Empty for none." className="max-w-xs"><input inputMode="decimal" className={controlInset} value={gsmTol} onChange={e => setGsmTol(e.target.value)} /></Field>
        <Field label="Weight difference limit %" hint="A bigger difference from the gate pass asks for a reason." className="max-w-xs">
          <input inputMode="decimal" className={controlInset} value={limit} onChange={e => setLimit(e.target.value)} />
        </Field>
        <div>
          <p className="text-[12px] text-stone-500 mb-2">Per process, used to say whether the required GSM can be reached. Leave a row empty for no verdict.</p>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 items-center text-[13px]">
            <span /> {COLS.map(([k, label]) => <span key={k} className="text-[11px] text-stone-500">{label}</span>)}
            {PROCESSES.map(p => (
              <div key={p} className="contents">
                <span className="text-stone-300">{p}</span>
                {COLS.map(([k, label]) => (
                  <input key={k} inputMode="decimal" aria-label={`${p} ${label}`} className={controlInset} value={rows[p]?.[k] ?? ""}
                    onChange={e => setRows(r => ({ ...r, [p]: { ...(r[p] ?? blank), [k]: e.target.value } }))} />
                ))}
              </div>
            ))}
          </div>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Customer">
            <SelectField inset value={partyId} onChange={e => setPartyId(e.target.value)}>
              <option value="">Choose…</option>{parties.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
            </SelectField>
          </Field>
          <Field label="Wastage is measured on" hint="Kept for the delivery challan; not used yet.">
            <SelectField inset value={basis} disabled={!partyId} onChange={e => setBasis(e.target.value)}>
              <option value="received">Received weight</option><option value="gate">Gate pass weight</option>
            </SelectField>
          </Field>
        </div>
      </div>
    </Drawer>
  );
}
