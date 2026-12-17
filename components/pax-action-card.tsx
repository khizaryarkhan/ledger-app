"use client";

// A change the model PROPOSED. It shows what would be sent in plain words, built from the
// STORED request (not the model's description of it), with the raw request one click away
// under "Technical details". Nothing happens until the person presses Apply. Applying runs
// it on the server as them, so their own permissions decide.

import { useEffect, useState } from "react";
import { Check, ChevronRight, Loader2, X } from "lucide-react";
import { describeRequest, describeResult } from "@/lib/pax/plain-request";
import { profileFor, type ProfileField } from "@/lib/pax/create-profiles";
import { controlInset } from "@/components/form-kit";
import { proposalReach, type UiAction } from "@/lib/pax/ui-shape";

const PAST: Record<string, string> = {
  applied: "Done",
  rejected: "Rejected",
  expired: "Expired. Ask again for a fresh card.",
  failed: "Failed",
  running: "Running",
};

/** The query exactly as the server sends it: objects as JSON, null and undefined left out. */
function queryString(query: unknown): string {
  if (!query || typeof query !== "object") return "";
  const pairs = Object.entries(query as Record<string, unknown>)
    .filter(([, v]) => v !== null && v !== undefined)
    .map(([k, v]) => [k, typeof v === "object" ? JSON.stringify(v) : String(v)] as [string, string]);
  return pairs.length ? `?${new URLSearchParams(pairs).toString()}` : "";
}

const BODY_PREVIEW = 900;
function bodyText(body: unknown): string {
  if (body === null || body === undefined) return "";
  const t = JSON.stringify(body, null, 2);
  return t.length > BODY_PREVIEW ? `${t.slice(0, BODY_PREVIEW)}\n… (${t.length - BODY_PREVIEW} more characters)` : t;
}

/** The value a stored body holds for a field, as the text an input shows. */
function initialText(body: unknown, key: string): string {
  const v = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>)[key] : undefined;
  return v === null || v === undefined || typeof v === "object" ? "" : String(v);
}

function DetailInput({ field, value, onChange, disabled }: { field: ProfileField; value: string; onChange: (v: string) => void; disabled: boolean }) {
  const cls = `${controlInset} h-8 text-[13px]`;
  if (field.kind === "select") {
    return (
      <select className={cls} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
        <option value="">Not set</option>
        {field.options?.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
    );
  }
  if (field.kind === "textarea") {
    return <textarea className={`${controlInset} text-[13px] min-h-[60px]`} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)} />;
  }
  return (
    <input className={cls} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)}
      type={field.kind === "date" ? "date" : field.kind === "email" ? "email" : "text"}
      inputMode={field.kind === "number" ? "decimal" : undefined} />
  );
}

/** locked: an "Apply all" run owns every waiting card, so the individual buttons are off until it ends. */
export function PaxActionCard({ action, locked = false }: { action: UiAction; locked?: boolean }) {
  const [status, setStatus] = useState(action.status);
  const [result, setResult] = useState<string | null>(action.result);
  // A refreshed conversation hands this card new props; without this the card kept its first status for ever.
  useEffect(() => { setStatus(action.status); setResult(action.result); }, [action.status, action.result]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const profile = profileFor(action.method, action.path);
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries((profile?.fields ?? []).map((f) => [f.key, initialText(action.body, f.key)])));
  const [showMore, setShowMore] = useState(false);

  async function decide(decision: "apply" | "reject") {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/pax-console/actions/${action.id}`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ decision, ...(decision === "apply" && edits() ? { edits: edits() } : {}) }),
      });
      const j = await res.json().catch(() => null);
      if (!res.ok) {
        if (res.status === 410) setStatus("expired");
        else setError(j?.error || "That did not work. Try again.");
        return;
      }
      setStatus(j.status);
      setResult(j.result ?? null);
    } catch {
      setError("Could not reach the server. Try again.");
    } finally {
      setBusy(false);
    }
  }

  /** Only what the person changed, so an untouched card sends exactly what was proposed. */
  function edits(): Record<string, string> | null {
    if (!profile) return null;
    const out: Record<string, string> = {};
    for (const f of profile.fields) if ((values[f.key] ?? "") !== initialText(action.body, f.key)) out[f.key] = values[f.key] ?? "";
    return Object.keys(out).length ? out : null;
  }

  const pending = status === "pending";
  const editable = pending && !!profile;
  const plain = describeRequest(action, action.names);
  // On an editable card the profile's fields are inputs, so the read-only list shows the rest.
  const profileKeys = new Set((profile?.fields ?? []).map((f) => f.key));
  const rest = editable && action.body && typeof action.body === "object" && !Array.isArray(action.body)
    ? Object.fromEntries(Object.entries(action.body as Record<string, unknown>).filter(([k]) => !profileKeys.has(k)))
    : action.body;
  const shownFields = editable ? describeRequest({ ...action, body: rest }, action.names).fields : plain.fields;
  const mainFields = (profile?.fields ?? []).filter((f) => f.required || f.ask || initialText(action.body, f.key) !== "");
  const moreFields = (profile?.fields ?? []).filter((f) => !mainFields.includes(f));
  const resultText = describeResult(status, result);
  const reach = proposalReach(action);
  const reachText = [reach.quickbooks && "changes QuickBooks", reach.email && "sends email"].filter(Boolean).join(" and ");
  const tone = status === "applied" ? "text-emerald-400" : status === "failed" ? "text-red-400" : "text-stone-400";

  return (
    <div className="self-stretch max-w-[68ch] rounded-lg border border-amber-500/30 bg-stone-900 p-3 space-y-2">
      <p className="text-[11px] font-medium uppercase tracking-wider text-amber-300">Proposed change</p>
      {reachText && <p className="text-[12px] font-medium text-amber-300">This {reachText}. Check it before applying: it cannot be undone from here.</p>}
      <p className="text-[15px] font-semibold text-white">{plain.title}</p>
      {editable && (
        <div className="space-y-2">
          <p className="text-[12px] text-stone-400">Fill in or correct the details before applying. Anything left blank is not saved.</p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-3 gap-y-2">
            {[...mainFields, ...(showMore ? moreFields : [])].map((f) => (
              <label key={f.key} className={`flex flex-col gap-1 ${f.kind === "textarea" ? "sm:col-span-2" : ""}`}>
                <span className="text-[12px] text-stone-400">{f.label}{f.required ? " *" : ""}</span>
                <DetailInput field={f} value={values[f.key] ?? ""} disabled={busy || locked} onChange={(v) => setValues((x) => ({ ...x, [f.key]: v }))} />
              </label>
            ))}
          </div>
          {moreFields.length > 0 && (
            <button type="button" onClick={() => setShowMore((v) => !v)} className="text-[12px] text-stone-400 hover:text-stone-200">
              {showMore ? "Fewer details" : `More details (${moreFields.length})`}
            </button>
          )}
        </div>
      )}
      {shownFields.length > 0 && (
        <dl className="grid grid-cols-[minmax(110px,auto)_1fr] gap-x-4 gap-y-1 text-[13px]">
          {shownFields.map((f, i) => (
            <div key={i} className="contents">
              <dt className="text-stone-400">{f.label}</dt>
              <dd className="text-stone-100 break-words">{f.value}</dd>
            </div>
          ))}
        </dl>
      )}
      {plain.tables.map((t, i) => (
        <div key={i} className="space-y-1">
          <p className="text-[12px] text-stone-400">{t.label}</p>
          <div className="overflow-x-auto rounded-lg border border-stone-800">
            <table className="w-full text-[12px]">
              <thead><tr>{t.columns.map((c) => <th key={c} className="text-left font-medium text-stone-400 px-2 py-1 border-b border-stone-800">{c}</th>)}</tr></thead>
              <tbody>{t.rows.map((r, j) => <tr key={j}>{r.map((v, k) => <td key={k} className="px-2 py-1 text-stone-200 border-b border-stone-800/60">{v}</td>)}</tr>)}</tbody>
            </table>
          </div>
          {t.more > 0 && <p className="text-[11px] text-stone-500">and {t.more} more, shown in Technical details</p>}
        </div>
      ))}
      <details className="group">
        <summary className="cursor-pointer list-none text-[12px] text-stone-500 hover:text-stone-300 inline-flex items-center gap-1">
          <ChevronRight size={12} className="group-open:rotate-90 transition-transform" />Technical details (exactly what will be sent)
        </summary>
        <pre className="mt-1 overflow-x-auto rounded-lg bg-stone-950 border border-stone-800 p-2 text-[12px] text-stone-200">{`${action.method} ${action.path}${queryString(action.query)}${bodyText(action.body) ? `\n${bodyText(action.body)}` : ""}`}</pre>
      </details>
      {pending ? (
        <div className="flex items-center gap-2">
          <button type="button" onClick={() => decide("apply")} disabled={busy || locked}
            className="h-8 px-3 rounded-lg bg-primary hover:bg-primary-hover text-white text-[13px] font-medium disabled:opacity-50 inline-flex items-center gap-2">
            {busy ? <Loader2 size={13} className="animate-spin" /> : <Check size={13} />}Apply
          </button>
          <button type="button" onClick={() => decide("reject")} disabled={busy || locked}
            className="h-8 px-3 rounded-lg text-[13px] text-stone-300 hover:bg-stone-800 disabled:opacity-50 inline-flex items-center gap-2">
            <X size={13} />Reject
          </button>
          {locked && <span className="text-[12px] text-stone-400">Included in Apply all: it will be applied in turn.</span>}
        </div>
      ) : (
        <p className={`text-[13px] ${tone}`}>{PAST[status] ?? status}{resultText ? `: ${resultText}` : ""}</p>
      )}
      {error && <p className="text-[12px] text-red-400">{error}</p>}
    </div>
  );
}
