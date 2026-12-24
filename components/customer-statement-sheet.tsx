"use client";

/**
 * Printable stock statement for a customer: their lot numbers beside ours, what was held, received, handed back and lost in the period, and
 * what is held at the end. Quantity and lot numbers only: no prices, no values. Meant to be sent to the customer.
 */

import { fmt, formatDate } from "@/lib/format";
import { PrintLetterhead } from "@/components/print-letterhead";
import type { Letterhead } from "@/lib/dyeing/letterhead";

export type StatementSheetData = {
  sender?: Letterhead;
  customer: { id: string; name: string }; from: string; to: string; balanced: boolean;
  rows: { lotId: string; lotNo: string | null; sourceLotNo: string | null; descriptor: string | null; itemName: string; uom: string | null; opening: number; received: number; converted: number; other: number; deliveredOut: number; loss: number; closing: number; rework: number; reworkLoss: number }[];
  totals: { uom: string; opening: number; received: number; converted: number; other: number; delivered: number; loss: number; closing: number; rework: number; reworkLoss: number }[];
};

const css = `
  *{box-sizing:border-box}
  html,body{margin:0;padding:0;background:#eceded;color:#000;font-family:Arial,Helvetica,sans-serif}
  .bar{position:sticky;top:0;z-index:5;display:flex;gap:12px;align-items:center;padding:10px 16px;background:#1b1f24;color:#fff;font-size:13px}
  .bar button{padding:6px 14px;border-radius:6px;border:0;background:#2563eb;color:#fff;font-weight:600;cursor:pointer}
  .page{width:297mm;min-height:210mm;margin:14px auto;background:#fff;padding:12mm;box-shadow:0 1px 3px rgba(0,0,0,.2)}
  h1{font-size:18pt;margin:0 0 2mm}
  .meta{display:grid;grid-template-columns:repeat(3,1fr);gap:2mm 6mm;font-size:9.5pt;margin-bottom:6mm}
  .meta b{display:block;font-size:7pt;letter-spacing:.08em;text-transform:uppercase;color:#555}
  .warn{border:1px solid #b00020;color:#b00020;padding:2mm 3mm;font-size:9pt;margin-bottom:4mm}
  table{width:100%;border-collapse:collapse;font-size:9pt;margin-bottom:5mm}
  th{text-align:left;font-size:7.5pt;letter-spacing:.06em;text-transform:uppercase;color:#444;border-bottom:1.5px solid #000;padding:1.5mm}
  td{border-bottom:.5px solid #999;padding:2mm 1.5mm;vertical-align:top}
  .r{text-align:right;font-variant-numeric:tabular-nums}
  .sm{font-size:8pt;color:#333}
  .tot td{font-weight:700;border-top:1.5px solid #000;border-bottom:0}
  @page{size:A4 landscape;margin:0}
  @media print{html,body{background:#fff}.bar{display:none}.page{margin:0;box-shadow:none}}
`;
const n = (v: number) => (Math.abs(v) < 1e-9 ? "—" : fmt.qty(v));

export function CustomerStatementSheet({ data }: { data: StatementSheetData }) {
  return (
    <>
      <style dangerouslySetInnerHTML={{ __html: css }} />
      <div className="bar"><button onClick={() => window.print()}>Print</button><span>Stock statement · {data.customer.name}</span></div>
      <div className="page">
        <PrintLetterhead from={data.sender} />
        <h1>Stock statement</h1>
        <div className="meta">
          <div><b>Customer</b>{data.customer.name}</div>
          <div><b>Period</b>{formatDate(data.from)} to {formatDate(data.to)}</div>
          <div><b>Basis</b>Quantity and lot numbers only</div>
        </div>
        {!data.balanced && <div className="warn">Some lots do not add up to what is held. Check them before sending this statement.</div>}
        <table>
          <thead><tr><th>Your lot</th><th>Our lot</th><th>Item</th><th className="r">Held at start</th><th className="r">Received</th><th className="r">Returned for rework</th><th className="r">Converted</th><th className="r">Handed back</th><th className="r">Process loss</th><th className="r">Rework loss</th><th className="r">Held at end</th></tr></thead>
          <tbody>
            {data.rows.map(r => (
              <tr key={r.lotId}>
                <td>{r.sourceLotNo ?? "—"}{r.descriptor ? <div className="sm">{r.descriptor}</div> : null}</td><td>{r.lotNo}</td><td>{r.itemName}{r.uom ? <span className="sm"> ({r.uom})</span> : null}</td>
                <td className="r">{n(r.opening)}</td><td className="r">{n(r.received)}</td><td className="r">{n(r.rework)}</td><td className="r">{n(r.converted + r.other)}</td><td className="r">{n(r.deliveredOut)}</td><td className="r">{n(r.loss)}</td><td className="r">{n(r.reworkLoss)}</td><td className="r"><b>{n(r.closing)}</b></td>
              </tr>
            ))}
            {data.totals.map(t => (
              <tr key={t.uom} className="tot"><td colSpan={3}>Total{t.uom ? ` (${t.uom})` : ""}</td><td className="r">{n(t.opening)}</td><td className="r">{n(t.received)}</td><td className="r">{n(t.rework)}</td><td className="r">{n(t.converted + t.other)}</td><td className="r">{n(t.delivered)}</td><td className="r">{n(t.loss)}</td><td className="r">{n(t.reworkLoss)}</td><td className="r">{n(t.closing)}</td></tr>
            ))}
          </tbody>
        </table>
        <p className="sm">Held at end = held at start + received + returned for rework + converted − handed back − process loss − rework loss. Process loss is the part of the quantity received that was lost in processing, released with the goods handed back. Converted is goods moved between lots by re-lotting or merging.</p>
      </div>
    </>
  );
}
