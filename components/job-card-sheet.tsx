"use client";

/**
 * Printable job card: travels with a customer's lot through the dyehouse. Shade, wash and Expected Completion Date large enough to
 * read at a machine, the lot number as a Code 128 barcode, and blank lines for the floor to write on. No prices.
 */

import { barcodeSvg } from "@/lib/barcode/code128";
import { lotBarcode } from "@/lib/inventory/lot-labels";
import { fmt, formatDate } from "@/lib/format";
import type { JobCard } from "@/lib/dyeing/job-card";

export type JobCardData = {
  lotNo: string | null; sourceLotNo: string | null; receivedDate: string | null; received: number; remaining: number;
  packageCount: number | null; descriptor: string | null; ownerName: string; itemName: string; uom: string | null; card: JobCard;
};

const css = `
  *{box-sizing:border-box}
  html,body{margin:0;padding:0;background:#eceded;color:#000;font-family:Arial,Helvetica,sans-serif}
  .bar{position:sticky;top:0;z-index:5;display:flex;gap:12px;align-items:center;padding:10px 16px;background:#1b1f24;color:#fff;font-size:13px}
  .bar button{padding:6px 14px;border-radius:6px;border:0;background:#2563eb;color:#fff;font-weight:600;cursor:pointer}
  .page{width:210mm;min-height:297mm;margin:14px auto;background:#fff;padding:12mm;box-shadow:0 1px 3px rgba(0,0,0,.2)}
  .top{display:flex;justify-content:space-between;gap:8mm;align-items:flex-start;margin-bottom:6mm}
  h1{font-size:18pt;margin:0 0 1mm}
  .cust{font-size:13pt}
  .bc{text-align:center}
  .hr{font-size:11pt;font-family:"Courier New",monospace;font-weight:700}
  .big{display:grid;grid-template-columns:1fr 1fr 1fr;border:1.5px solid #000;margin-bottom:6mm}
  .big div{padding:3mm 4mm;border-left:1px solid #000;min-height:24mm}
  .big div:first-child{border-left:0}
  b.k{display:block;font-size:7pt;letter-spacing:.08em;text-transform:uppercase;color:#555;margin-bottom:1mm}
  .v{font-size:17pt;font-weight:700;line-height:1.15;word-break:break-word}
  .meta{display:grid;grid-template-columns:repeat(3,1fr);gap:3mm 6mm;font-size:10pt;margin-bottom:6mm}
  table{width:100%;border-collapse:collapse;font-size:9pt}
  th{text-align:left;font-size:7.5pt;letter-spacing:.06em;text-transform:uppercase;border-bottom:1.5px solid #000;padding:1.5mm}
  td{border-bottom:.5px solid #999;height:11mm;padding:1.5mm;font-weight:700}
  @page{size:A4;margin:0}
  @media print{html,body{background:#fff}.bar{display:none}.page{margin:0;box-shadow:none}}
`;

const STAGES = ["Weigh-out", "Dyeing", "Colour check", "Wash", "Dry", "Inspection"];

export function JobCardSheet({ data }: { data: JobCardData }) {
  const bc = lotBarcode(data.lotNo);
  const qty = `${fmt.qty(data.received)} ${data.uom ?? ""}`.trim();
  return (
    <>
      <style dangerouslySetInnerHTML={{ __html: css }} />
      <div className="bar"><button onClick={() => window.print()}>Print</button><span>Job card · {data.lotNo ?? ""}</span></div>
      <div className="page">
        <div className="top">
          <div><h1>Job card</h1><div className="cust">{data.ownerName}</div></div>
          {"values" in bc ? (
            <div className="bc">
              <div dangerouslySetInnerHTML={{ __html: barcodeSvg(bc.values, { moduleMm: 0.35, heightMm: 14 }) }} />
              <div className="hr">{data.lotNo}</div>
            </div>
          ) : <div className="hr">{data.lotNo}</div>}
        </div>
        <div className="big">
          <div><b className="k">Colour</b><span className="v">{data.card.shade ?? "—"}</span></div>
          <div><b className="k">Wash</b><span className="v">{data.card.wash ?? "—"}</span></div>
          <div><b className="k">Expected Completion Date</b><span className="v">{data.card.promisedDate ? formatDate(data.card.promisedDate) : "—"}</span></div>
        </div>
        <div className="meta">
          <div><b className="k">Goods</b>{data.itemName}{data.descriptor ? ` · ${data.descriptor}` : ""}</div>
          <div><b className="k">Quantity received</b>{qty}</div>
          <div><b className="k">Packages</b>{data.packageCount ?? "—"}</div>
          <div><b className="k">Customer&apos;s lot</b>{data.sourceLotNo ?? "—"}</div>
          <div><b className="k">Received</b>{data.receivedDate ? formatDate(data.receivedDate) : "—"}</div>
          {data.card.note && <div><b className="k">Note</b>{data.card.note}</div>}
        </div>
        <table>
          <thead><tr><th style={{ width: "22%" }}>Stage</th><th style={{ width: "20%" }}>Machine</th><th>Operator</th><th>Date and time</th><th>Result or note</th></tr></thead>
          <tbody>{STAGES.map(s => <tr key={s}><td>{s}</td><td /><td /><td /><td /></tr>)}</tbody>
        </table>
      </div>
    </>
  );
}
