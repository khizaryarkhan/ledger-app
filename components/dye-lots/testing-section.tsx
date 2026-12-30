"use client";

/** The testing report of a dye lot: its revisions, and the drawer that records the next one. Never shows the dye bath. */

import { useCallback, useEffect, useState } from "react";
import { FlaskConical, Printer } from "lucide-react";
import { useJob } from "@/components/use-job";
import { Button } from "@/components/ui";
import { Drawer, DrawerFooter, Field, SelectField, controlInset } from "@/components/form-kit";
import { fmt, formatDate, localToday } from "@/lib/format";
import { METRICS, computedResult, isJudged, lineVerdict, metricsFor, readFigures, type Result } from "@/lib/dyeing/testing";
import type { draftFor } from "@/lib/dyeing/testing-server";

type Draft = Awaited<ReturnType<typeof draftFor>>;
export const RESULT_TONE: Record<string, string> = { Pass: "text-emerald-400", Hold: "text-amber-400", Fail: "text-rose-400" };

/** `openKey` changes when the page asks for the report drawer (the job's next step). */
export function TestingSection({ dyeLotId, stamp, openKey = 0, onSaved }: { dyeLotId: string; stamp: string; openKey?: number; onSaved: (message: string) => void }) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const [err, setErr] = useState("");
  const [open, setOpen] = useState(false);
  const load = useCallback(async () => {
    const res = await fetch(`/api/customer-stock/testing-reports?dyeLotId=${dyeLotId}`);
    const d = await res.json().catch(() => null);
    if (res.ok && d?.lines) { setDraft(d); setErr(""); } else setErr(d?.error || "Could not load the testing reports");
  }, [dyeLotId]);
  useEffect(() => { load().catch(() => setErr("Could not load the testing reports")); }, [load, stamp]);

  useEffect(() => { if (openKey > 0) setOpen(true); }, [openKey]);
  const { may } = useJob();

  return (
    <section>
      <div className="flex items-center justify-between mb-2 gap-3">
        <h2 className="text-[15px] font-semibold text-stone-100">Testing report</h2>
        <div className="flex items-center gap-3">
          {draft?.required && <span className="text-[12px] text-stone-500">Required before dispatch for this customer</span>}
          {draft?.notReady && <span className="text-[12px] text-stone-500">{draft.notReady}</span>}
          {may("check") && <Button variant="secondary" icon={FlaskConical} disabled={!draft || !!draft.notReady} onClick={() => setOpen(true)}>{draft?.reports.length ? "Record re-test" : "Record report"}</Button>}
        </div>
      </div>
      {err && <p className="text-[13px] text-rose-400">{err}</p>}
      {draft && !draft.reports.length && <p className="text-[13px] text-stone-500">No report yet.</p>}
      <ul className="space-y-1.5">
        {draft?.reports.map((r, i) => (
          <li key={r.id} className={`flex flex-wrap items-baseline gap-x-3 text-[13px] ${i ? "opacity-60" : ""}`}>
            <span className="font-mono text-stone-200">{r.reportNo} v{r.revision}</span>
            <span className={RESULT_TONE[r.result]}>{r.result}{r.concessionReason ? " (concession)" : ""}</span>
            <span className="text-stone-500">{formatDate(r.testDate)}{r.testedBy ? ` · ${r.testedBy}` : ""}</span>
            {r.concessionReason && <span className="text-stone-400">{r.concessionReason}</span>}
            <a href={`/print/testing-report/${r.id}`} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-[12px] text-sky-400 hover:underline"><Printer size={12} /> Print</a>
          </li>
        ))}
      </ul>
      {open && draft && !draft.notReady && <ReportDrawer dyeLotId={dyeLotId} draft={draft} onClose={() => setOpen(false)} onDone={m => { setOpen(false); load(); onSaved(m); }} />}
    </section>
  );
}

function ReportDrawer({ dyeLotId, draft, onClose, onDone }: { dyeLotId: string; draft: Draft; onClose: () => void; onDone: (m: string) => void }) {
  const [figures, setFigures] = useState<Record<string, Record<string, string>>>(() =>
    Object.fromEntries(draft.lines.map(l => [l.lotId, Object.fromEntries(Object.entries(l.measured).map(([k, v]) => [k, String(v)]))])));
  const [testDate, setTestDate] = useState(localToday());
  const [testedBy, setTestedBy] = useState("");
  const [note, setNote] = useState("");
  const [asked, setAsked] = useState("");
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const verdicts = draft.lines.map(l => {
    const read = readFigures(figures[l.lotId], l.trim, l.label);
    return "error" in read ? { failures: [read.error], missing: [] as string[] } : lineVerdict(l, read.figures, draft.limits);
  });
  const computed: Result = computedResult(verdicts);
  const judged = isJudged(draft.lines, draft.limits);
  const set = (lotId: string, key: string, v: string) => setFigures(f => ({ ...f, [lotId]: { ...f[lotId], [key]: v } }));

  async function save() {
    if (!judged && !asked) return setErr("Choose the result: Pass, Hold or Fail.");
    setSaving(true); setErr(null);
    const res = await fetch("/api/customer-stock/testing-reports", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ dyeLotId, testDate, testedBy, note, result: asked || null, concessionReason: reason, lines: draft.lines.map(l => ({ lotId: l.lotId, figures: figures[l.lotId] })) }),
    });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) { setErr(d?.error || "Could not save the report"); setSaving(false); return; }
    onDone(`${d.reportNo} v${d.revision} saved: ${d.result}`);
  }

  const last = draft.reports[0];
  return (
    <Drawer size="2xl" title={last ? `Re-test · ${last.reportNo} v${last.revision + 1}` : "Testing report"}
      subtitle={`${draft.header.partyName} · ${draft.header.shade}${draft.header.colourRef ? ` · ${draft.header.colourRef}` : ""} · lot ${draft.header.dyeLotNo}`}
      onClose={onClose} footer={<DrawerFooter saving={saving} onClose={onClose} onSave={save} saveLabel="Save report" err={err} />}>
      <div className="space-y-4">
        <div className="grid grid-cols-2 gap-3">
          <Field label="Test date" required><input type="date" className={controlInset} value={testDate} onChange={e => setTestDate(e.target.value)} /></Field>
          <Field label="Tested by"><input className={controlInset} value={testedBy} onChange={e => setTestedBy(e.target.value)} /></Field>
        </div>
        <table className="w-full text-[13px]">
          <thead><tr className="text-left text-[12px] text-stone-300">
            <th className="py-1 pr-2 font-semibold">Test</th>
            {draft.lines.map(l => <th key={l.lotId} className="py-1 px-1 font-semibold">{l.label}
              {!l.trim && <span className="block font-normal text-stone-500">{[l.reqGsm ? `${fmt.qty(l.reqGsm)} gsm` : null, l.reqWidth ? `${fmt.qty(l.reqWidth)}"` : null].filter(Boolean).join(" · ") || "no requirement"}</span>}
              {l.batchGsms.length > 1 && <span className="block font-normal text-stone-500">measured {l.batchGsms.map(g => fmt.qty(g)).join(" and ")} gsm</span>}
            </th>)}
          </tr></thead>
          <tbody>
            {METRICS.filter(m => draft.lines.some(l => metricsFor(l.trim).includes(m))).map(m => (
              <tr key={m.key}>
                <td className="py-1 pr-2 text-stone-400">{m.label}</td>
                {draft.lines.map(l => (
                  <td key={l.lotId} className="py-1 px-1">
                    {metricsFor(l.trim).includes(m)
                      ? <input inputMode="decimal" aria-label={`${l.label}: ${m.label}`} className={controlInset} value={figures[l.lotId]?.[m.key] ?? ""} onChange={e => set(l.lotId, m.key, e.target.value)} />
                      : <span className="text-stone-600">—</span>}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        <div className="text-[12px] space-y-0.5">
          {judged ? <p className="text-[13px]">Verdict from the figures: <span className={RESULT_TONE[computed]}>{computed}</span></p> : <p className="text-amber-400">No test limits apply to these goods, so the figures are recorded but not judged. Choose the result yourself.</p>}
          {verdicts.map((v, i) => v.failures.length || v.missing.length ? (
            <p key={draft.lines[i].lotId} className="text-stone-400">{draft.lines[i].label}: {[...v.failures, ...(v.missing.length ? [`not recorded: ${v.missing.join(", ")}`] : [])].join("; ")}</p>
          ) : null)}
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Result to record" required={!judged}>
            <SelectField inset value={asked} onChange={e => setAsked(e.target.value)}>
              <option value="">{judged ? "As the figures say" : "Choose…"}</option>
              {!judged && <option value="Pass">Pass</option>}
              <option value="Hold">Hold</option>
              {computed !== "Fail" && <option value="Fail">Fail</option>}
              {computed === "Fail" && <option value="Pass">Pass with concession (admin)</option>}
            </SelectField>
          </Field>
          {asked === "Pass" && computed === "Fail" && <Field label="Concession reason" required><input className={controlInset} value={reason} onChange={e => setReason(e.target.value)} /></Field>}
        </div>
        <Field label="Note"><input className={controlInset} value={note} onChange={e => setNote(e.target.value)} /></Field>
      </div>
    </Drawer>
  );
}
