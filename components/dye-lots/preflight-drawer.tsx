"use client";

/** The checks shown when Start is pressed, wherever it is pressed. */

import { useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, Ban } from "lucide-react";
import { FinishingDrawer } from "@/components/dye-lots/finishing-drawer";
import { Drawer, DrawerFooter, Field, controlInset } from "@/components/form-kit";

type Checks = { batchNo: string | null; machine: string; blocks: string[]; warnings: string[]; cleanDown: boolean; preDye: boolean };

export function PreflightDrawer({ batchId, onClose, onStarted }: { batchId: string; onClose: () => void; onStarted: (message: string) => void }) {
  const [checks, setChecks] = useState<Checks | null>(null);
  const [reason, setReason] = useState("");
  const [recording, setRecording] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const url = `/api/production/batches/${batchId}/preflight`;

  async function read(method: "GET" | "POST") {
    const res = await fetch(url, { method });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) { setErr(d?.error || "Could not check this batch"); return; }
    setChecks(d);
  }
  useEffect(() => { read("GET"); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [batchId]);

  async function start() {
    setBusy(true); setErr(null);
    const res = await fetch(`/api/production/batches/${batchId}`, {
      method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ status: "Running", overrideReason: reason || undefined }),
    }).catch(() => null);
    if (!res) { setErr("The internet dropped. Close this and look whether the batch has started."); setBusy(false); return; }
    const d = await res.json().catch(() => ({}));
    if (!res.ok) { setErr(d?.error || "Could not start the batch"); setBusy(false); return; }
    onStarted("Batch started");
  }

  if (recording) return <FinishingDrawer batchId={batchId} onClose={() => { setRecording(false); setChecks(null); read("GET"); }} />;

  return (
    <Drawer title={`Start ${checks?.batchNo ?? "batch"}`} subtitle={checks?.machine} onClose={onClose}
      footer={<DrawerFooter saving={busy} onClose={onClose} onSave={start} saveLabel="Start batch" err={err} saveDisabled={!checks || (checks.blocks.length > 0 && !reason.trim())} />}>
      {!checks ? <p className="text-[13px] text-stone-500">Checking…</p> : (
        <div className="space-y-4">
          {checks.blocks.map(b => <p key={b} className="flex items-start gap-2 text-[13px] text-rose-400"><Ban size={15} className="mt-0.5 flex-shrink-0" /> {b}</p>)}
          {checks.warnings.map(w => <p key={w} className="flex items-start gap-2 text-[13px] text-amber-400"><AlertTriangle size={15} className="mt-0.5 flex-shrink-0" /> {w}</p>)}
          {!checks.blocks.length && !checks.warnings.length && <p className="flex items-center gap-2 text-[13px] text-emerald-400"><CheckCircle2 size={15} /> All checks pass.</p>}
          {checks.preDye && <button type="button" onClick={() => setRecording(true)} className="h-8 px-3 mr-2 rounded-md text-[12px] ring-1 ring-stone-700 bg-stone-800 text-stone-200">Record these steps</button>}
          {checks.cleanDown && <button type="button" onClick={() => read("POST")} className="h-8 px-3 rounded-md text-[12px] ring-1 ring-stone-700 bg-stone-800 text-stone-200">Clean-down done</button>}
          {checks.blocks.length > 0 && (
            <Field label="Reason to start anyway" hint="Admins only. It is kept on the batch.">
              <input className={controlInset} value={reason} onChange={e => setReason(e.target.value)} />
            </Field>
          )}
        </div>
      )}
    </Drawer>
  );
}
