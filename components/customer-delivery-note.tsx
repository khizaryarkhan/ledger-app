"use client";

/**
 * Printable delivery note for goods handed back to a customer: their lot references beside ours, the load each came from, what went
 * out, what the lot gave up and the loss, and the checks recorded on the load. Quantity and lot number only: no prices, no values.
 */

import { fmt, formatDate } from "@/lib/format";
import { PrintLetterhead } from "@/components/print-letterhead";
import type { Letterhead } from "@/lib/dyeing/letterhead";

export type DeliveryNoteData = {
  from?: Letterhead;
  deliveryNo: string | null; deliveryDate: string; ref: string | null; note: string | null; status: string; partyName: string | null;
  lines: { id: string; lotNo: string | null; sourceLotNo: string | null; itemName: string; uom: string | null; descriptor: string | null; batchNo: string | null; qtyOut: number; released: number; loss: number; lossPct: number | null; checks: { name: string; result: string; value: string | null }[]; rework?: boolean }[];
  totals: { qtyOut: number; released: number; loss: number };
};

const css = `
  *{box-sizing:border-box}
  html,body{margin:0;padding:0;background:#eceded;color:#000;font-family:Arial,Helvetica,sans-serif}
  .bar{position:sticky;top:0;z-index:5;display:flex;gap:12px;align-items:center;padding:10px 16px;background:#1b1f24;color:#fff;font-size:13px}
  .bar button{padding:6px 14px;border-radius:6px;border:0;background:#2563eb;color:#fff;font-weight:600;cursor:pointer}
  .page{width:210mm;min-height:297mm;margin:14px auto;background:#fff;padding:12mm;box-shadow:0 1px 3px rgba(0,0,0,.2)}
  h1{font-size:18pt;margin:0 0 2mm}
  .void{color:#b00020;font-weight:700;font-size:11pt;margin-bottom:3mm}
  .meta{display:grid;grid-template-columns:repeat(3,1fr);gap:2mm 6mm;font-size:9.5pt;margin-bottom:6mm}
  .meta b{display:block;font-size:7pt;letter-spacing:.08em;text-transform:uppercase;color:#555}
  table{width:100%;border-collapse:collapse;font-size:9pt;margin-bottom:5mm}
  th{text-align:left;font-size:7.5pt;letter-spacing:.06em;text-transform:uppercase;color:#444;border-bottom:1.5px solid #000;padding:1.5mm}
  td{border-bottom:.5px solid #999;padding:2mm 1.5mm;vertical-align:top}
  .r{text-align:right;font-variant-numeric:tabular-nums}
  .sm{font-size:8pt;color:#333}
  .tot td{font-weight:700;border-top:1.5px solid #000;border-bottom:0}
  .sign{display:grid;grid-template-columns:1fr 1fr;gap:12mm;margin-top:16mm;font-size:9pt}
  .sign div{border-top:.5px solid #000;padding-top:1.5mm}
  @page{size:A4;margin:0}
  @media print{html,body{background:#fff}.bar{display:none}.page{margin:0;box-shadow:none}}
`;

export function CustomerDeliveryNote({ data }: { data: DeliveryNoteData }) {
  return (
    <>
      <style dangerouslySetInnerHTML={{ __html: css }} />
      <div className="bar"><button onClick={() => window.print()}>Print</button><span>Delivery note · {data.deliveryNo ?? ""}</span></div>
      <div className="page">
        <PrintLetterhead from={data.from} />
        <h1>Delivery note</h1>
        {data.status === "Void" && <div className="void">VOID: this delivery was cancelled.</div>}
        <div className="meta">
          <div><b>Delivery no.</b>{data.deliveryNo ?? "—"}</div>
          <div><b>Date</b>{formatDate(data.deliveryDate)}</div>
          <div><b>Customer</b>{data.partyName ?? "—"}</div>
          <div><b>Reference</b>{data.ref ?? "—"}</div>
          {data.note && <div style={{ gridColumn: "span 2" }}><b>Note</b>{data.note}</div>}
        </div>
        <table>
          <thead><tr><th>Your lot</th><th>Our lot</th><th>Item</th><th>Batch</th><th className="r">Delivered</th><th className="r">Process loss</th><th>Checks</th></tr></thead>
          <tbody>
            {data.lines.map(l => (
              <tr key={l.id}>
                <td>{l.sourceLotNo ?? "—"}{l.descriptor ? <div className="sm">{l.descriptor}</div> : null}</td>
                <td>{l.lotNo}</td>
                <td>{l.itemName}{l.rework ? <div className="sm">Rework of returned goods</div> : null}</td>
                <td>{l.batchNo}</td>
                <td className="r"><b>{fmt.qty(l.qtyOut)}</b> {l.uom ?? ""}</td>
                <td className="r">{fmt.qty(l.loss)}{l.lossPct != null ? <div className="sm">{l.loss < 0 ? `gain ${fmt.qty(-l.lossPct)} %` : `${fmt.qty(l.lossPct)} %`}</div> : null}</td>
                <td className="sm">{l.checks.length ? l.checks.map((c, i) => <div key={i}>{c.name}: {c.result}{c.value ? ` (${c.value})` : ""}</div>) : "—"}</td>
              </tr>
            ))}
            <tr className="tot"><td colSpan={4}>Total</td><td className="r">{fmt.qty(data.totals.qtyOut)}</td><td className="r">{fmt.qty(data.totals.loss)}</td><td /></tr>
          </tbody>
        </table>
        <p className="sm">Process loss is the part of the quantity received for these lots that was lost in processing, shared in proportion to what is delivered here.</p>
        <div className="sign"><div>Delivered by (name, signature)</div><div>Received by (name, signature, date)</div></div>
      </div>
    </>
  );
}
