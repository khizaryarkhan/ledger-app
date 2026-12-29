"use client";

/** One sample in full: what was asked, what the lab found, and the one thing to do next. */

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { FlaskConical, Image as ImageIcon, PencilLine, RotateCcw, TestTube, Trash2 } from "lucide-react";
import { Button } from "@/components/ui";
import { Drawer, Field, Section, controlInset, t } from "@/components/form-kit";
import { SampleDrawer } from "@/components/samples/sample-drawer";
import { TestDrawer } from "@/components/samples/test-drawer";
import { TestHistory } from "@/components/samples/test-history";
import { fmt, formatDateShort } from "@/lib/format";
import { SAMPLE_STAGE } from "@/lib/dyeing/samples";
import type { SampleRow, TestRow } from "@/lib/dyeing/samples-server";

type Detail = SampleRow & { history: TestRow[] };

export function SampleDetail({ id, test, onClose, onChanged }: { id: string; /** Open straight on the fabric test. */ test?: boolean; onClose: () => void; onChanged: (message: string) => void }) {
  const [s, setS] = useState<Detail | null>(null);
  const [err, setErr] = useState("");
  const [open, setOpen] = useState<"edit" | "test" | "cancel" | null>(test ? "test" : null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const res = await fetch(`/api/customer-stock/samples/${id}`).catch(() => null), d = await res?.json().catch(() => null);
    if (!res?.ok || !d?.id) return setErr(d?.error || "Could not load the sample.");
    setErr(""); setS(d);
  }, [id]);
  useEffect(() => { load(); }, [load]);
  const changed = (message: string) => { setOpen(null); load(); onChanged(message); };

  async function status(next: "Open" | "Closed" | "Cancelled") {
    setBusy(true); setErr("");
    const res = await fetch(`/api/customer-stock/samples/${id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ status: next, reason }) }).catch(() => null);
    const d = await res?.json().catch(() => null);
    setBusy(false);
    if (!res?.ok) return setErr(d?.error || "Could not change the sample.");
    setReason(""); changed(`${s!.sampleNo} ${next === "Open" ? "reopened" : next.toLowerCase()}.`);
  }

  const live = s?.status === "Open";
  return (
    <>
      <Drawer title={s?.sampleNo ?? "Sample"} size="xl" onClose={onClose} subtitle={s ? `${s.partyName} · ${s.colour}` : undefined}
        footer={
          <div className="flex items-center justify-end gap-3">
            {err && <p role="alert" className="mr-auto text-[12px] text-rose-400">{err}</p>}
            <Button variant="ghost" onClick={onClose}>Close window</Button>
            {live && s!.stage === "test" && <Button icon={TestTube} onClick={() => setOpen("test")}>Test the fabric</Button>}
            {live && s!.stage === "formula" && <Button disabled={busy} onClick={() => status("Closed")} title="The customer has the answer, so nothing more is waiting">Finish the sample</Button>}
            {s && !live && <Button variant="secondary" icon={RotateCcw} disabled={busy} onClick={() => status("Open")}>Reopen</Button>}
          </div>}>
        {!s ? <p className={t.secondary}>{err || "Loading…"}</p> : (
          <div className="space-y-6">
            <Section title={SAMPLE_STAGE[s.stage]} desc={s.stage === "test" ? "The lab tests the fabric and says what it is." : s.stage === "formula" ? "Make a formula and send a dyed sample to the customer. Finish it here when they have answered." : s.statusReason ?? undefined}>
              <dl className="grid grid-cols-3 gap-x-4 gap-y-3 text-[13px]">
                <Fact label="Fabric">{!s.hasFabric ? "Colour reference only" : s.itemName ?? "Not known yet"}</Fact>
                <Fact label="The customer calls it">{s.statedFabric ?? "—"}</Fact>
                <Fact label="Received as">{!s.hasFabric ? "—" : s.receivedName ?? "Not known"}</Fact>
                <Fact label="Colour wanted">{s.colour}{s.colourRef && <span className="block text-stone-400">{s.colourRef}</span>}</Fact>
                <Fact label="Colour standard">{s.hasStandard ? s.standardPlace ? `Kept in ${s.standardPlace}` : "Received" : "None"}</Fact>
                <Fact label="Size">{[s.grams != null ? `${fmt.qty(s.grams)} g` : "", s.size].filter(Boolean).join(", ") || "—"}</Fact>
                <Fact label="Received on">{formatDateShort(s.receivedDate)}</Fact>
                <Fact label="Needed by">{s.neededBy ? formatDateShort(s.neededBy) : "—"}</Fact>
                <Fact label="Customer's reference">{s.customerRef ?? "—"}</Fact>
              </dl>
              {s.note && <p className={`${t.secondary} mt-3`}>Note: {s.note}</p>}
            </Section>
            {s.hasFabric && <Section title="Fabric tests">{s.history.length ? <TestHistory tests={s.history} /> : <p className={t.secondary}>Not tested yet.</p>}</Section>}
            <Section title="What you can do">
              <div className="flex flex-wrap gap-2">
                {live && s.hasFabric && s.stage === "formula" && <Button size="sm" variant="secondary" icon={TestTube} onClick={() => setOpen("test")}>Test again</Button>}
                {live && s.stage === "formula" && <a href="/supply-chain/formulas" className={linkButton}><FlaskConical size={13} /> Formulas</a>}
                {live && <Button size="sm" variant="secondary" icon={PencilLine} onClick={() => setOpen("edit")}>Edit</Button>}
                {s.photoName && <a href={`/api/customer-stock/samples/${s.id}/photo`} target="_blank" rel="noopener noreferrer" className={linkButton}><ImageIcon size={13} /> Photo</a>}
                {live && <Button size="sm" variant="secondary" icon={Trash2} onClick={() => setOpen(open === "cancel" ? null : "cancel")}>Cancel the sample</Button>}
              </div>
              {open === "cancel" && (
                <div className="flex items-end gap-2 mt-3">
                  <Field label="Why" required className="flex-1"><input autoFocus className={controlInset} value={reason} onChange={e => setReason(e.target.value)} /></Field>
                  <Button variant="danger" disabled={busy || !reason.trim()} onClick={() => status("Cancelled")}>Cancel it</Button>
                </div>
              )}
            </Section>
          </div>
        )}
      </Drawer>
      {open === "edit" && s && <SampleDrawer sample={s} onClose={() => setOpen(null)} onDone={changed} />}
      {open === "test" && live && s!.hasFabric && s && <TestDrawer subject={{ kind: "sample", id: s.id, title: s.sampleNo, itemId: s.itemId, itemName: s.itemName, stated: s.statedFabric, history: s.history }} onClose={() => setOpen(null)} onDone={changed} />}
    </>
  );
}

const linkButton = "inline-flex items-center gap-1.5 h-7 px-2.5 rounded-md text-[12px] font-semibold ring-1 ring-stone-700 bg-stone-800 text-stone-200 hover:text-stone-100";

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return <div><dt className="text-[12px] text-stone-400">{label}</dt><dd className="text-stone-100">{children}</dd></div>;
}
