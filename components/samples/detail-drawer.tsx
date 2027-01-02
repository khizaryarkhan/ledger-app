"use client";

/** One sample in full: what was asked, what the lab found, and the one thing to do next. */

import { useCallback, useEffect, useState } from "react";
import { CheckCircle2, ClipboardList, FlaskConical, History, Image as ImageIcon, Palette, PencilLine, Printer, RotateCcw, Send, Shirt, TestTube } from "lucide-react";
import { ShadeDot } from "@/components/shade-name";
import { endUseLabel, incomingLabel, kindLabel, lightsText, testLabel, testsMissing, toleranceText } from "@/lib/dyeing/sample-request";
import { useJob } from "@/components/use-job";
import { Button } from "@/components/ui";
import { Drawer, Field, controlInset, t } from "@/components/form-kit";
import { Card, Fact, Facts, Steps, linkButton } from "@/components/samples/detail-parts";
import { SampleDrawer } from "@/components/samples/sample-drawer";
import { TestDrawer } from "@/components/samples/test-drawer";
import { AnswerDrawer } from "@/components/samples/answer-drawer";
import { DipDrawer } from "@/components/samples/dip-drawer";
import { TellCustomer, mailNote } from "@/components/customer-window/tell-customer";
import { DipHistory } from "@/components/samples/dip-history";
import { MemoryMatches, type MemoryMatch } from "@/components/colour-memory/matches";
import { ReadingNote } from "@/components/colour-memory/reading-note";
import { SwatchDrawer } from "@/components/colour-memory/swatch-drawer";
import { uploadDipPhoto } from "@/components/customer-stock/gate-pass-photo";
import { askConfirm } from "@/lib/dialogs";
import { TestHistory } from "@/components/samples/test-history";
import { formatDateShort, localToday } from "@/lib/format";
import { SAMPLE_STAGE, fabricReceived, sampleEnd, sampleSteps } from "@/lib/dyeing/samples";
import { dueState } from "@/lib/dyeing/job-card";
import { whoHolds } from "@/lib/dyeing/job-duties";
import type { DipRow } from "@/lib/dyeing/lab-dips-server";
import type { SampleRow, TestRow } from "@/lib/dyeing/samples-server";

type Detail = SampleRow & { repeatOfNo: string | null; history: TestRow[]; labDips: DipRow[]; colourFile: string | null };
const WHAT_NEXT: Partial<Record<SampleRow["stage"], string>> = {
  test: "The lab tests the fabric and says what it is.", formula: "Dye a small piece and record what went into it.", send: "Send it to the customer and mark the day it went.",
  report: "Print the results and send them to the customer, then close the sample.",
  answer: "Record what the customer says. A yes becomes the approval and its formula.",
};

const intoView = (el: HTMLElement | null) => el?.scrollIntoView({ block: "nearest" });
const DUE: Record<string, string> = { late: "font-semibold text-rose-400", soon: "font-semibold text-amber-400", ok: "text-stone-300" };

export function SampleDetail({ id, test, onClose, onChanged }: { id: string; /** Open straight on the fabric test. */ test?: boolean; onClose: () => void; onChanged: (message: string) => void }) {
  const { may } = useJob();
  const [s, setS] = useState<Detail | null>(null);
  const [err, setErr] = useState("");
  const [open, setOpen] = useState<"edit" | "test" | "dip" | "swatch" | "end" | null>(test ? "test" : null);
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
  const live = s?.status === "Open", waiting = s?.labDips.filter(d => d.decision === "Pending") ?? [], approved = s?.labDips.find(d => d.decision === "Approved");
  const lab = may("lab"), mine = may("sample_in"), end = s && live ? sampleEnd({ ...s, dips: s.labDips }) : null,
    mayEnd = end?.status === "Cancelled" || end?.why === "results" ? mine : lab,   // once a lab dip went out, ending it is the lab's to decide
    sendNow = live && s!.stage === "send";
  const finish = end?.why === "results" && !missing.length;   // the last step of a sample that was only tested

  const headline = !s ? "" : !live && approved ? "Approved" : SAMPLE_STAGE[s.stage];
  const next = !s ? "" : !live ? s.statusReason ?? "" : s.stage === "formula" && approved ? `Already approved${approved.approvalNo ? ` as ${approved.approvalNo}` : ""}. Dye another lab dip, or close the sample.`
    : s.stage === "formula" && newest > 0 ? `Round ${newest} was not approved. Dye the next one.` : s.stage === "report" && missing.length ? `Still to test: ${missing.join(", ")}.` : WHAT_NEXT[s.stage] ?? "";

  const memory = live && lab && s!.kind !== "test" && (
    <Card icon={History} title="Colour memory" desc="Colours you have dyed before that are near this one.">
      <MemoryMatches query={`sampleId=${s!.id}`} stamp={reads} onRead={() => setOpen("swatch")} onUse={s!.stage === "test" ? undefined : m => { setFrom(m); setOpen("dip"); }} />
    </Card>
  );
  return (
    <>
      <Drawer title={s?.sampleNo ?? "Sample"} size="xl" onClose={onClose} subtitle={s ? `${s.partyName} · ${kindLabel(s.kind)}${s.repeatOfNo ? ` of ${s.repeatOfNo}` : ""}` : undefined}
        footer={
          <div className="flex flex-wrap items-center justify-end gap-3">
            {err && <p role="alert" className="mr-auto text-[12px] text-rose-400">{err}</p>}
            {live && !lab && !finish && <p className="mr-auto text-[12px] text-stone-400">Waiting for: {whoHolds("lab")}</p>}
            <Button variant="ghost" onClick={onClose}>Close window</Button>
            {live && lab && (s!.stage === "test" || (s!.stage === "report" && missing.length > 0)) && <Button icon={TestTube} onClick={() => setOpen("test")}>{s!.stage === "test" ? "Test the fabric" : "Record the other tests"}</Button>}
            {live && lab && s!.stage === "formula" && <Button icon={FlaskConical} onClick={() => setOpen("dip")}>{newest ? "Record the next lab dip" : "Record a lab dip"}</Button>}
            {sendNow && lab && <>
              <label className="flex items-center gap-2 text-[12px] text-stone-400">Sent on <input type="date" max={localToday()} className={`${controlInset} !w-36`} value={sentOn} onChange={e => setSentOn(e.target.value)} /></label>
              <Button icon={Send} disabled={busy || mailTo === ""} onClick={() => dipCall(`/api/customer-stock/samples/${id}/dips`, "PATCH", { sentDate: sentOn, email: mailTo }, `${s!.sampleNo}: lab dip marked as sent.`)}>Mark as sent</Button>
            </>}
            {live && lab && s!.stage === "answer" && (waiting.length === 1 || !!s!.customerSaid) && <Button onClick={() => setAnswering(s!.customerSaid?.dipId ?? waiting[0].id)}>Record the answer</Button>}
            {finish && mine && <Button icon={CheckCircle2} disabled={busy} onClick={() => status("Closed")}>{end!.label}</Button>}
            {s && !live && mine && <Button variant="secondary" icon={RotateCcw} disabled={busy} onClick={() => status("Open")}>Reopen</Button>}
          </div>}>
        {!s ? <p className={t.secondary}>{err || "Loading…"}</p> : (
          <div className="space-y-5">
            {/* Where it stands, and what it waits for */}
            <div className="space-y-4">
              <div className="flex flex-wrap items-start gap-x-4 gap-y-3">
                <div className="min-w-[14rem] flex-1">
                  <h2 className={t.pageTitle}>{headline}</h2>
                  {next && <p className="mt-0.5 text-[13px] text-stone-300">{next}</p>}
                </div>
                <div className="sm:text-right text-[13px]">
                  {s.rush && live && <p className="font-semibold text-amber-400">Rush</p>}
                  {s.neededBy && <p className={live ? DUE[dueState(s.neededBy, localToday())] : "text-stone-400"}>Needed by {formatDateShort(s.neededBy)}</p>}
                </div>
              </div>
              {live && <Steps steps={sampleSteps({ ...s, dips: s.labDips })} />}
              <div className="flex flex-wrap gap-2">
                <a href={`/print/sample-tag/${s.id}`} target="_blank" rel="noopener noreferrer" className={linkButton}><Printer size={13} /> Print tag</a>
                {s.history.length > 0 && <a href={`/print/sample-results/${s.id}`} target="_blank" rel="noopener noreferrer" className={linkButton}><Printer size={13} /> Print test results</a>}
                {live && mine && <Button size="sm" variant="secondary" icon={PencilLine} onClick={() => setOpen("edit")}>Edit details</Button>}
              </div>
              {sendNow && lab && <div className="max-w-md"><TellCustomer partyId={s.partyId} value={mailTo} onChange={setMailTo} label="Email the customer that the lab dip waits for their approval" /></div>}
            </div>

            {/* The work in hand comes first. */}
            {s.labDips.length > 0 && (
              <Card icon={FlaskConical} title="Lab dips" right={live && lab && (s.stage === "send" || s.stage === "answer") && <Button size="sm" variant="secondary" icon={FlaskConical} onClick={() => setOpen("dip")}>Record another</Button>}>
                <DipHistory judged={s} dips={s.labDips} live={live && lab} onAnswer={d => setAnswering(d.id)} onPhoto={addPhoto} onChanged={changed}
                  onRemove={async d => { if (await askConfirm("Remove this lab dip? It has not been sent to the customer.")) dipCall(`/api/customer-stock/lab-dips/${d.id}`, "DELETE", undefined, "Lab dip removed."); }} />
              </Card>
            )}

            {s.kind !== "test" && (
              <Card icon={Palette} title="Colour wanted" right={s.shadePhoto && <a href={`/api/customer-stock/shades/${s.shadeId}/photo`} target="_blank" rel="noopener noreferrer" className={linkButton}><ImageIcon size={13} /> Swatch photo</a>}>
                <div className="flex items-center gap-3">
                  {s.colourFamily && <ShadeDot colour={s.colourFamily} depth={s.depth} size={32} />}
                  <div className="min-w-0"><p className={t.heading}>{s.colour}</p>{s.colourRef && <p className="text-[13px] text-stone-300">{s.colourRef}</p>}</div>
                </div>
                <Facts>
                  <Fact label="Judge under">{lightsText(s.light1, s.light2)}</Fact>
                  <Fact label="Lab dips to offer">{s.optionsWanted != null && <>{s.optionsWanted}{round > 0 && round < s.optionsWanted && live && <span className="text-amber-400"> · {round} dyed so far</span>}</>}</Fact>
                  <Fact label="Buyer's tolerance">{s.tolerance != null && `dE ${toleranceText(s.tolerance)} (CMC 2:1)`}</Fact>
                  <Fact label="Where their swatch is">{s.hasStandard ? <>{s.standardPlace ?? "Received, place not noted"}{s.returnSwatch && <span className="block text-amber-400">Return it to the customer</span>}</> : "No swatch came"}</Fact>
                </Facts>
                {s.swatchReading && (
                  <div className="space-y-2 border-t border-stone-800 pt-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="flex-1 text-[13px] font-semibold text-stone-100">Colour file (QTX)</p>
                      {live && lab && <>
                        <Button size="sm" variant="secondary" onClick={() => setOpen("swatch")}>Choose another file</Button>
                        <Button size="sm" variant="ghost" disabled={busy} onClick={async () => { if (await askConfirm("Remove this colour file from the sample?")) dipCall(`/api/customer-stock/samples/${id}/reading`, "PUT", { remove: true }, "Colour file removed."); }}>Remove</Button>
                      </>}
                    </div>
                    <ReadingNote kept={s.colourFile ? { href: `/api/customer-stock/colour-files?sample=${s.id}`, name: s.colourFile } : undefined} read={s.swatchReading} wanted={{ name: s.colour, colour: s.colourFamily }} />
                    <p className={t.secondary}>Colour memory uses this file to find the nearest colours you have dyed.</p>
                  </div>
                )}
              </Card>
            )}

            <Card icon={Shirt} title="Fabric" right={s.photoName && <a href={`/api/customer-stock/samples/${s.id}/photo`} target="_blank" rel="noopener noreferrer" className={linkButton}><ImageIcon size={13} /> Photo</a>}>
              <div>
                <p className={t.heading}>{!s.hasFabric ? "No fabric came, only a colour" : s.itemName ?? "Not known yet"}</p>
                {s.statedFabric && <p className={t.secondary}>The customer&apos;s paper says &quot;{s.statedFabric}&quot;</p>}
              </div>
              <Facts>
                <Fact label="Fabric received">{s.hasFabric && (fabricReceived(s) ?? "Not noted")}</Fact>
                <Fact label="Came as">{s.incomingState && incomingLabel(s.incomingState)}</Fact>
                <Fact label="What it is for">{s.endUse && endUseLabel(s.endUse)}</Fact>
                <Fact label="Dye method asked for">{s.processes?.join(", ")}</Fact>
                <Fact label="Finish asked for">{s.finishes?.join(", ")}</Fact>
                <Fact label="Afterwards">{s.returnFabric && <span className="text-amber-400">Return what is left</span>}</Fact>
              </Facts>
            </Card>

            {s.hasFabric && (
              <Card icon={TestTube} title="Fabric tests" desc={[s.testStandard, s.washTemp != null && `washed at ${s.washTemp} °C`].filter(Boolean).join(", ") || undefined}
                right={live && lab && s.history.length > 0 && <Button size="sm" variant="secondary" icon={TestTube} onClick={() => setOpen("test")}>{missing.length ? "Record the other tests" : "Record another test"}</Button>}>
                {!!s.askedTests?.length && (
                  <ul aria-label="Tests the customer asked for" className="flex flex-wrap gap-2 text-[12px]">
                    {s.askedTests.map(testLabel).map(label => missing.includes(label)
                      ? <li key={label} className={`rounded-md px-2 py-1 ring-1 ring-stone-700 ${live ? "text-amber-400" : "text-stone-400"}`}>{label}: {live ? "to do" : "not done"}</li>
                      : <li key={label} className="inline-flex items-center gap-1 rounded-md px-2 py-1 ring-1 ring-stone-700 text-emerald-400"><CheckCircle2 size={12} aria-hidden /> {label}: done</li>)}
                  </ul>
                )}
                {s.history.length ? <TestHistory tests={s.history} /> : <p className={t.secondary}>Not tested yet.</p>}
              </Card>
            )}

            {memory}

            <Card icon={ClipboardList} title="Customer's details">
              <Facts>
                <Fact label="Received on">{formatDateShort(s.receivedDate)}</Fact>
                <Fact label="Buyer or brand">{s.brand}</Fact>
                <Fact label="Season">{s.season}</Fact>
                <Fact label="Customer's order no.">{s.orderRef}</Fact>
                <Fact label="Style no.">{s.styleNo}</Fact>
                <Fact label="Customer's sample no.">{s.customerRef}</Fact>
                <Fact label="Who to ask">{s.contact}</Fact>
              </Facts>
              {s.note && <p className="text-[13px] text-stone-300">Note: {s.note}</p>}
            </Card>

            {end && !finish && mayEnd && (
              <div className="border-t border-stone-800 pt-4">
                {open !== "end" ? (
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <p className={t.secondary}>{end.text}</p>
                    <Button size="sm" variant="secondary" disabled={busy} onClick={async () => { if (end.needsReason) return setOpen("end"); if (await askConfirm(`${missing.length ? `Not tested yet: ${missing.join(", ")}. ` : ""}Close ${s.sampleNo}? It leaves the lab's list and can be reopened.`)) status(end.status); }}>{end.label}</Button>
                  </div>
                ) : (
                  <div ref={intoView} className="flex flex-wrap items-end gap-2">
                    <Field label={`Why ${end.status === "Cancelled" ? "cancel it" : "close it"}?`} required className="min-w-[12rem] flex-1"><input autoFocus className={controlInset} value={reason} onChange={e => setReason(e.target.value)} /></Field>
                    <Button variant="ghost" onClick={() => { setOpen(null); setReason(""); }}>Keep it</Button>
                    <Button variant="danger" disabled={busy || !reason.trim()} onClick={() => status(end.status)}>{end.label}</Button>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </Drawer>
      {open === "edit" && s && <SampleDrawer sample={s} onClose={() => setOpen(null)} onDone={changed} />}
      {open === "dip" && s && <DipDrawer sample={s} dips={s.labDips} from={from && { id: from.formulaId, name: `${from.formula} · ${from.shade}` }} onClose={() => { setOpen(null); setFrom(null); }} onDone={changed} />}
      {open === "swatch" && s && <SwatchDrawer sample={s} onClose={() => setOpen(null)} onDone={changed} />}
      {answering && <AnswerDrawer dipId={answering} onClose={() => setAnswering(null)} onDone={changed} />}
      {open === "test" && live && s!.hasFabric && s && <TestDrawer subject={{ kind: "sample", id: s.id, title: s.sampleNo, itemId: s.itemId, itemName: s.itemName, stated: s.statedFabric, asked: s.askedTests, how: [s.testStandard, s.washTemp != null && `washed at ${s.washTemp} °C`].filter(Boolean).join(", "), history: s.history }} onClose={() => setOpen(null)} onDone={changed} />}
    </>
  );
}
