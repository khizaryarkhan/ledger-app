"use client";

/** The tag that stays with a sample: its number, what to do with it, and a QR code that opens it. One label of 100 x 70 mm for each sample. */

import { useEffect, useState } from "react";
import QRCode from "qrcode";
import { formatDate } from "@/lib/format";
import { kindLabel, lightsText, testLabel } from "@/lib/dyeing/sample-request";
import { fabricReceived } from "@/lib/dyeing/samples";
import type { SampleRow } from "@/lib/dyeing/samples-server";

const css = `
  *{box-sizing:border-box} html,body{margin:0;padding:0;background:#eceded;color:#000;font-family:Arial,Helvetica,sans-serif}
  .bar{display:flex;gap:12px;align-items:center;padding:10px 16px;background:#1b1f24;color:#fff;font-size:13px}
  .bar button{padding:6px 14px;border-radius:6px;border:0;background:#2563eb;color:#fff;font-weight:600;cursor:pointer}
  .tag{width:100mm;height:70mm;margin:14px auto;background:#fff;padding:4mm;display:grid;grid-template-columns:1fr 27mm;gap:3mm;overflow:hidden}
  h1{font-size:17pt;font-weight:700;margin:0} .who{font-size:10pt;font-weight:700;margin:.5mm 0 1mm} p{margin:0 0 .6mm;font-size:8.5pt;line-height:1.25} .colour{font-size:11pt;font-weight:700}
  .rush{display:inline-block;background:#000;color:#fff;font-weight:700;font-size:10pt;padding:.5mm 2mm;margin-left:2mm;vertical-align:middle}
  .qr img{width:27mm;height:27mm;display:block} .qr p{text-align:center;font-size:7.5pt}
  @page{size:100mm 70mm;margin:0}
  @media print{html,body{background:#fff}.bar{display:none}.tag{margin:0;break-after:page}.tag:last-child{break-after:auto}}
`;

type Tagged = { s: SampleRow & { repeatOfNo: string | null }; qr: string };

export function SampleTags({ ids, note }: { ids: string[]; note?: string }) {
  const [tags, setTags] = useState<Tagged[] | null>(null);
  const [err, setErr] = useState("");
  const wanted = ids.join(",");
  useEffect(() => {
    if (!wanted) return setErr("Tick the samples first, then print their tags.");
    Promise.all(wanted.split(",").map(async id => {
      const r = await fetch(`/api/customer-stock/samples/${id}`), d = await r.json().catch(() => null);
      if (!r.ok || !d?.id) throw new Error(d?.error || "Could not load this sample");
      return { s: d, qr: await QRCode.toDataURL(`${window.location.origin}/supply-chain/samples?open=${d.id}`, { margin: 1, width: 400, errorCorrectionLevel: "M" }) };
    })).then(setTags).catch((e: Error) => setErr(e.message));
  }, [wanted]);
  if (!tags) return <div style={{ padding: 40, fontFamily: "system-ui" }}>{err || "Loading…"}</div>;
  return (
    <>
      <style dangerouslySetInnerHTML={{ __html: css }} />
      <div className="bar"><button onClick={() => window.print()}>Print</button><span>{tags.length === 1 ? tags[0].s.sampleNo : `${tags.length} tags`}. Paper 100 x 70 mm, at 100 %.{note ? ` ${note}` : ""}</span></div>
      {tags.map(x => <Tag key={x.s.id} {...x} />)}
    </>
  );
}

function Tag({ s, qr }: Tagged) {
  const back = [s.returnSwatch && "swatch", s.returnFabric && "fabric"].filter(Boolean).join(" and ");
  const lines = [
    s.kind !== "test" && [s.colourRef, lightsText(s.light1, s.light2) && `judge under ${lightsText(s.light1, s.light2)}`].filter(Boolean).join(" · "),
    s.hasFabric ? `Fabric: ${s.itemName ?? s.statedFabric ?? "to be tested"}` : "No fabric came with it",
    fabricReceived(s) && `Received: ${fabricReceived(s)}`,
    !!s.askedTests?.length && `Tests: ${s.askedTests.map(testLabel).join(", ")}`,
    [s.brand, s.styleNo && `style ${s.styleNo}`, s.customerRef && `their no. ${s.customerRef}`].filter(Boolean).join(" · "),
  ].filter(Boolean) as string[];
  return (
      <div className="tag">
        <div>
          <h1>{s.sampleNo}{s.rush && <span className="rush">RUSH</span>}</h1>
          <p className="who">{s.partyName}</p>
          <p>{kindLabel(s.kind)}{s.repeatOfNo && ` of ${s.repeatOfNo}`}{s.optionsWanted ? ` · ${s.optionsWanted} option${s.optionsWanted === 1 ? "" : "s"}` : ""}</p>
          {s.kind !== "test" && <p className="colour">{s.colour}</p>}
          {lines.map((l, i) => <p key={i}>{l}</p>)}
        </div>
        <div className="qr">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={qr} alt={`QR code of ${s.sampleNo}`} />
          <p>Received<br /><b>{formatDate(s.receivedDate)}</b></p>
          {s.neededBy && <p>Needed by<br /><b>{formatDate(s.neededBy)}</b></p>}
          {back && <p><b>Return the {back}</b></p>}
        </div>
      </div>
  );
}
