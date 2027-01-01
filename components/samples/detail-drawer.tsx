"use client";

/** One sample in full: what was asked, what the lab found, and the one thing to do next. */

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { FlaskConical, Image as ImageIcon, PencilLine, Printer, RotateCcw, Send, TestTube, Trash2 } from "lucide-react";
import { ShadeName } from "@/components/shade-name";
import { endUseLabel, incomingLabel, kindLabel, lightsText, testLabel, testsMissing, toleranceText } from "@/lib/dyeing/sample-request";
import { useJob } from "@/components/use-job";
import { Button } from "@/components/ui";
import { Drawer, Field, Section, controlInset, t } from "@/components/form-kit";
import { SampleDrawer } from "@/components/samples/sample-drawer";
import { TestDrawer } from "@/components/samples/test-drawer";
import { AnswerDrawer } from "@/components/samples/answer-drawer";
import { DipDrawer } from "@/components/samples/dip-drawer";
import { TellCustomer, mailNote } from "@/components/customer-window/tell-customer";
import { DipHistory } from "@/components/samples/dip-history";
import { MemoryMatches, type MemoryMatch } from "@/components/colour-memory/matches";
import { SwatchDrawer } from "@/components/colour-memory/swatch-drawer";
import { uploadDipPhoto } from "@/components/customer-stock/gate-pass-photo";
import { askConfirm } from "@/lib/dialogs";
import { TestHistory } from "@/components/samples/test-history";
import { fmt, formatDateShort, localToday } from "@/lib/format";
import { SAMPLE_STAGE } from "@/lib/dyeing/samples";
import type { DipRow } from "@/lib/dyeing/lab-dips-server";
import type { SampleRow, TestRow } from "@/lib/dyeing/samples-server";

type Detail = SampleRow & { repeatOfNo: string | null; history: TestRow[]; labDips: DipRow[] };
const WHAT_NEXT: Partial<Record<SampleRow["stage"], string>> = {
  test: "The lab tests the fabric and says what it is.", formula: "Dye a small piece and record what went into it.", send: "Send it to the customer and mark the day it went.",
  report: "Print the results and send them to the customer, then close the sample.",
  answer: "Record what the customer says. A yes becomes the approval and its formula.",
};

export function SampleDetail({ id, test, onClose, onChanged }: { id: string; /** Open straight on the fabric test. */ test?: boolean; onClose: () => void; onChanged: (message: string) => void }) {
  const { may } = useJob();
  const [s, setS] = useState<Detail | null>(null);
  const [err, setErr] = useState("");
  const [open, setOpen] = useState<"edit" | "test" | "dip" | "swatch" | "cancel" | null>(test ? "test" : null);
  const [from, setFrom] = useState<MemoryMatch | null>(null);
  const [reads, setReads] = useState(0);
  const [answering, setAnswering] = useState<string | null>(null);
  const [sentOn, setSentOn] = useState(localToday());
  const [mailTo, setMailTo] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const res = await fetch(`/api/customer-stock/samples/${id}`).catch(() => null), d = await res?.json().catch(() => null);
    if (!res?.ok || !d?.id) return setErr(d?.error || "Could not load the sample.");
    setErr(""); setS(d);
  }, [id]);
  useEffect(() => { load(); }, [load]);
  const changed = (message: string) => { setOpen(null); setFrom(null); setAnswering(null); setReads(n => n + 1); load(); onChanged(message); };

  async function status(next: "Open" | "Closed" | "Cancelled") {
    setBusy(true); setErr("");
    const res = await fetch(`/api/customer-stock/samples/${id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ status: next, reason }) }).catch(() => null);
    const d = await res?.json().catch(() => null);
    setBusy(false);
    if (!res?.ok) return setErr(d?.error || "Could not change the sample.");
    setReason(""); changed(`${s!.sampleNo} ${next === "Open" ? "reopened" : next.toLowerCase()}.`);
  }

  /** A change to this sample's lab dips, saying what went wrong where it was pressed. */
  async function dipCall(url: string, method: string, body: object | undefined, message: string) {
    setBusy(true); setErr("");
    const res = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: body && JSON.stringify(body) }).catch(() => null);
    const d = await res?.json().catch(() => null);
    setBusy(false);
    if (!res?.ok) return setErr(d?.error || "That did not work.");
    changed(message + mailNote(d));
  }
  async function addPhoto(d: DipRow, file: File) {
    setErr("");
    try { await uploadDipPhoto(d.id, file); changed("Photo saved."); } catch (e: any) { setErr(e.message); }
  }

  const missing = s ? testsMissing(s.askedTests, s.history.map(h => h.figures)) : [], newest = Math.max(0, ...(s?.labDips.map(d => d.round) ?? [])), round = s?.labDips.filter(d => d.round === newest).length ?? 0;
  const live = s?.status === "Open", waiting = s?.labDips.filter(d => d.decision === "Pending") ?? [];
  return (
    <>
      <Drawer title={s?.sampleNo ?? "Sample"} size="xl" onClose={onClose} subtitle={s ? `${s.partyName} · ${s.colour}` : undefined}
        footer={
          <div className="flex items-center justify-end gap-3">
            {err && <p role="alert" className="mr-auto text-[12px] text-rose-400">{err}</p>}
            <Button variant="ghost" onClick={onClose}>Close window</Button>
            {live && s!.stage === "test" && may("lab") && <Button icon={TestTube} onClick={() => setOpen("test")}>Test the fabric</Button>}
            {live && s!.stage === "formula" && may("lab") && <Button icon={FlaskConical} onClick={() => setOpen("dip")}>Record a lab dip</Button>}
            {live && s!.stage === "send" && <>
              <label className="flex items-center gap-2 text-[12px] text-stone-400">Sent on <input type="date" max={localToday()} className={`${controlInset} !w-36`} value={sentOn} onChange={e => setSentOn(e.target.value)} /></label>
              <Button icon={Send} disabled={busy || mailTo === ""} onClick={() => dipCall(`/api/customer-stock/samples/${id}/dips`, "PATCH", { sentDate: sentOn, email: mailTo }, `${s!.sampleNo}: lab dip marked as sent.`)}>Mark as sent</Button>
            </>}
            {live && s!.stage === "answer" && (waiting.length === 1 || !!s!.customerSaid) && may("lab") && <Button onClick={() => setAnswering(s!.customerSaid?.dipId ?? waiting[0].id)}>Record the answer</Button>}
            {s && !live && <Button variant="secondary" icon={RotateCcw} disabled={busy} onClick={() => status("Open")}>Reopen</Button>}
          </div>}>
        {!s ? <p className={t.secondary}>{err || "Loading…"}</p> : (
          <div className="space-y-6">
            <Section title={SAMPLE_STAGE[s.stage]} desc={WHAT_NEXT[s.stage] ?? s.statusReason ?? undefined}>
              <p className="mb-3 text-[13px] text-stone-300">{s.rush && <span className="font-semibold text-amber-400">Rush · </span>}{kindLabel(s.kind)}{s.repeatOfNo && ` of ${s.repeatOfNo}`}</p>
              <dl className="grid grid-cols-2 sm:grid-cols-3 gap-x-4 gap-y-3 text-[13px]">
                <Fact label="Fabric">{!s.hasFabric ? "Colour reference only" : s.itemName ?? "Not known yet"}</Fact>
                {s.statedFabric && <Fact label="Fabric on their paper">{s.statedFabric}</Fact>}
                <Fact label="Fabric noted by the store">{!s.hasFabric ? "—" : s.receivedName ?? "Not known"}</Fact>
                {s.kind !== "test" && <Fact label="Colour wanted"><ShadeName name={s.colour} colour={s.colourFamily} depth={s.depth} />{s.colourRef && <span className="block text-stone-400">{s.colourRef}</span>}</Fact>}
                {s.swatchReading && <Fact label="Colour reading">{s.swatchReading.name}</Fact>}
                {lightsText(s.light1, s.light2) && <Fact label="Judge under">{lightsText(s.light1, s.light2)}</Fact>}
                {s.tolerance != null && <Fact label="Buyer's tolerance">dE {toleranceText(s.tolerance)} (CMC 2:1)</Fact>}
                {s.optionsWanted != null && <Fact label="Options wanted">{s.optionsWanted}{round > 0 && round < s.optionsWanted && live ? <span className="text-amber-400"> · {round} dyed so far</span> : null}</Fact>}
                {s.kind !== "test" && <Fact label="Colour swatch">{s.hasStandard ? s.standardPlace ? `Kept in ${s.standardPlace}` : "Received" : "None"}{s.returnSwatch && <span className="block text-amber-400">Return it to the customer</span>}</Fact>}
                <Fact label="Size">{[s.grams != null ? `${fmt.qty(s.grams)} g` : "", s.size].filter(Boolean).join(", ") || "—"}{s.returnFabric && <span className="block text-amber-400">Return what is left</span>}</Fact>
                {s.incomingState && <Fact label="Came as">{incomingLabel(s.incomingState)}</Fact>}
                {s.endUse && <Fact label="What it is for">{endUseLabel(s.endUse)}</Fact>}
                {!!s.processes?.length && <Fact label="Dye method asked for">{s.processes.join(", ")}</Fact>}
                {!!s.finishes?.length && <Fact label="Finish asked for">{s.finishes.join(", ")}</Fact>}
                {s.brand && <Fact label="Buyer or brand">{[s.brand, s.season].filter(Boolean).join(", ")}</Fact>}
                {!s.brand && s.season && <Fact label="Season">{s.season}</Fact>}
                {s.orderRef && <Fact label="Customer's order no.">{s.orderRef}</Fact>}
                {s.styleNo && <Fact label="Style no.">{s.styleNo}</Fact>}
                {s.contact && <Fact label="Who to ask">{s.contact}</Fact>}
                {!!s.askedTests?.length && <Fact label="Tests wanted">{s.askedTests.map(testLabel).join(", ")}{missing.length > 0 && live && <span className="block text-amber-400">Still to record: {missing.join(", ")}</span>}</Fact>}
                {(s.testStandard || s.washTemp != null) && <Fact label="Tested to">{[s.testStandard, s.washTemp != null && `washed at ${s.washTemp} °C`].filter(Boolean).join(", ")}</Fact>}
                <Fact label="Received on">{formatDateShort(s.receivedDate)}</Fact>
                <Fact label="Needed by">{s.neededBy ? formatDateShort(s.neededBy) : "—"}</Fact>
                <Fact label="Customer's sample no.">{s.customerRef ?? "—"}</Fact>
              </dl>
              {live && s.stage === "send" && may("lab") && <div className="mt-4 max-w-md"><TellCustomer partyId={s.partyId} value={mailTo} onChange={setMailTo} label="Email the customer that the lab dip waits for their approval" /></div>}
              {s.note && <p className={`${t.secondary} mt-3`}>Note: {s.note}</p>}
            </Section>
            {s.hasFabric && <Section title="Fabric tests">{s.history.length ? <TestHistory tests={s.history} /> : <p className={t.secondary}>Not tested yet.</p>}</Section>}
            {live && s.kind !== "test" && may("lab") && <Section title="Colour memory" desc="What you have dyed before that is near this colour.">
              <MemoryMatches query={`sampleId=${s.id}`} stamp={reads} onRead={() => setOpen("swatch")}
                onUse={s.stage === "test" ? undefined : m => { setFrom(m); setOpen("dip"); }} />
            </Section>}
            {s.stage !== "test" && s.kind !== "test" && <Section title="Lab dips">{s.labDips.length
              ? <DipHistory dips={s.labDips} live={live} onAnswer={d => setAnswering(d.id)} onPhoto={addPhoto} onChanged={changed}
                  onRemove={async d => { if (await askConfirm("Remove this lab dip? It has not been sent to the customer.")) dipCall(`/api/customer-stock/lab-dips/${d.id}`, "DELETE", undefined, "Lab dip removed."); }} />
              : <p className={t.secondary}>None dyed yet.</p>}</Section>}
            <Section title="What you can do">
              <div className="flex flex-wrap gap-2">
                {live && s.hasFabric && s.stage !== "test" && may("lab") && <Button size="sm" variant="secondary" icon={TestTube} onClick={() => setOpen("test")}>Test again</Button>}
                {live && (s.stage === "send" || s.stage === "answer") && may("lab") && <Button size="sm" variant="secondary" icon={FlaskConical} onClick={() => setOpen("dip")}>Record another lab dip</Button>}
                {live && s.stage !== "test" && <Button size="sm" variant="secondary" disabled={busy} onClick={async () => { if (await askConfirm(s.kind === "test" ? (missing.length ? `Not recorded yet: ${missing.join(", ")}. Close it anyway?` : "Close this sample? It leaves the lab's list.") : "Close this sample without an approval? It leaves the lab's list.")) status("Closed"); }}>{s.kind === "test" ? "Close: the results are sent" : "Close without an approval"}</Button>}
                <a href={`/print/sample-tag/${s.id}`} target="_blank" rel="noopener noreferrer" className={linkButton}><Printer size={13} /> Print tag</a>
                {s.history.length > 0 && <a href={`/print/sample-results/${s.id}`} target="_blank" rel="noopener noreferrer" className={linkButton}><Printer size={13} /> Print results</a>}
                {live && <Button size="sm" variant="secondary" icon={PencilLine} onClick={() => setOpen("edit")}>Edit</Button>}
                {s.shadePhoto && <a href={`/api/customer-stock/shades/${s.shadeId}/photo`} target="_blank" rel="noopener noreferrer" className={linkButton}><ImageIcon size={13} /> Swatch photo</a>}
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
      {open === "dip" && s && <DipDrawer sample={s} dips={s.labDips} from={from && { id: from.formulaId, name: `${from.formula} · ${from.shade}` }} onClose={() => { setOpen(null); setFrom(null); }} onDone={changed} />}
      {open === "swatch" && s && <SwatchDrawer sample={s} onClose={() => setOpen(null)} onDone={changed} />}
      {answering && <AnswerDrawer dipId={answering} onClose={() => setAnswering(null)} onDone={changed} />}
      {open === "test" && live && s!.hasFabric && s && <TestDrawer subject={{ kind: "sample", id: s.id, title: s.sampleNo, itemId: s.itemId, itemName: s.itemName, stated: s.statedFabric, asked: s.askedTests, history: s.history }} onClose={() => setOpen(null)} onDone={changed} />}
    </>
  );
}

const linkButton = "inline-flex items-center gap-1.5 h-7 px-2.5 rounded-md text-[12px] font-semibold ring-1 ring-stone-700 bg-stone-800 text-stone-200 hover:text-stone-100";

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return <div><dt className="text-[12px] text-stone-400">{label}</dt><dd className="text-stone-100">{children}</dd></div>;
}
