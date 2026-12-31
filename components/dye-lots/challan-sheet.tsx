"use client";

/** The printed delivery challan: grey against finished weight by dye lot, with a total per lot. No prices. */

import { fmt, formatDate } from "@/lib/format";
import { PrintLetterhead } from "@/components/print-letterhead";
import type { Letterhead } from "@/lib/dyeing/letterhead";
import { groupByLot, waste, totalsOf, type ChallanLine, type Totals } from "@/lib/dyeing/challan";

export type ChallanData = {
  from?: Letterhead;
  deliveryNo: string | null; deliveryDate: string; ref: string | null; note: string | null; status: string; partyName: string | null;
  vehicle: string | null; driver: string | null;
  lines: { lotId: string; qtyOut: number; challan: ChallanLine | null }[];
};

const css = `
  *{box-sizing:border-box}
  html,body{margin:0;padding:0;background:#eceded;color:#000;font-family:Arial,Helvetica,sans-serif}
  .bar{position:sticky;top:0;z-index:5;display:flex;gap:12px;align-items:center;padding:10px 16px;background:#1b1f24;color:#fff;font-size:13px}
  .bar button{padding:6px 14px;border-radius:6px;border:0;background:#2563eb;color:#fff;font-weight:600;cursor:pointer}
  .page{width:297mm;min-height:210mm;margin:14px auto;background:#fff;padding:9mm;box-shadow:0 1px 3px rgba(0,0,0,.2)}
  h1{font-size:17pt;margin:0 0 2mm}
  .void{color:#b00020;font-weight:700;font-size:11pt;margin-bottom:3mm}
  .meta{display:flex;flex-wrap:wrap;gap:2mm 10mm;font-size:9pt;margin-bottom:4mm}
  .meta b{display:block;font-size:7pt;letter-spacing:.08em;text-transform:uppercase;color:#555}
  table{width:100%;border-collapse:collapse;font-size:8pt}
  th,td{border:.5px solid #777;padding:1.2mm;text-align:left;vertical-align:top}
  th{font-size:7pt;text-transform:uppercase;background:#f1f1f1}
  .r{text-align:right;font-variant-numeric:tabular-nums}
  .tot td{font-weight:700;background:#f7f7f7}
  .sign{display:grid;grid-template-columns:repeat(3,1fr);gap:12mm;margin-top:16mm;font-size:9pt}
  .sign div{border-top:.5px solid #000;padding-top:1.5mm}
  @page{size:A4 landscape;margin:0}
  @media print{html,body{background:#fff}.bar{display:none}.page{margin:0;box-shadow:none}}
`;

function Figures({ t }: { t: Totals }) {
  const w = waste(t.grey, t.finished);
  return (
    <>
      <td className="r">{t.rolls || "—"}</td><td className="r">{t.grey == null ? "—" : fmt.qty(t.grey)}</td><td className="r">{fmt.qty(t.finished)}</td>
      <td className="r">{w ? fmt.qty(w.kg) : "—"}</td><td className="r">{w ? `${fmt.qty(w.pct)}%` : "—"}</td>
    </>
  );
}

export function DeliveryChallan({ data }: { data: ChallanData }) {
  const lots = groupByLot(data.lines.filter(l => l.challan) as { lotId: string; qtyOut: number; challan: ChallanLine }[]);
  const grand = totalsOf(lots.flatMap(l => l.rows));
  const hasRef = lots.some(l => l.rows.some(r => r.exporterRef));   // only older receipts carry one
  const gatePasses = [...new Set(lots.flatMap(l => l.rows.map(r => r.gatePassNo)).filter(Boolean))].join(", ");
  return (
    <>
      <style dangerouslySetInnerHTML={{ __html: css }} />
      <div className="bar"><button onClick={() => window.print()}>Print</button><span>Delivery challan · {data.deliveryNo ?? ""}</span></div>
      <div className="page">
        <PrintLetterhead from={data.from} />
        <h1>Delivery challan {data.deliveryNo}</h1>
        {data.status === "Void" && <div className="void">VOID: this delivery was cancelled.</div>}
        <div className="meta">
          <span><b>To</b>{data.partyName}</span>
          <span><b>Date</b>{formatDate(data.deliveryDate)}</span>
          {gatePasses && <span><b>Your gate pass no.</b>{gatePasses}</span>}
          {data.ref && <span><b>Reference</b>{data.ref}</span>}
          {data.vehicle && <span><b>Vehicle</b>{data.vehicle}</span>}
          {data.driver && <span><b>Driver</b>{data.driver}</span>}
        </div>
        <table>
          <thead><tr>
            <th>PO / Style</th><th>Our lot</th><th>Your lot</th>{hasRef && <th>Ref</th>}<th>Fabric</th><th>Colour</th><th>Process</th>
            <th className="r">Rolls</th><th className="r">Grey Wt</th><th className="r">Finished Wt</th><th className="r">Wast. kg</th><th className="r">Wast. %</th>
          </tr></thead>
          <tbody>
            {lots.map(lot => [
              ...lot.rows.map((r, i) => (
                <tr key={`${lot.dyeLotNo}-${i}`}>
                  <td>{[r.pdoNo, r.styleNo].filter(Boolean).join(" / ") || "—"}</td><td>{lot.dyeLotNo ?? "—"}{r.rework ? " · Rework" : ""}</td>
                  <td>{r.exporterLotNo ?? "—"}</td>{hasRef && <td>{r.exporterRef ?? "—"}</td>}<td>{r.fabric}</td>
                  <td>{r.colour ?? "—"}{r.colourRef && <div>{r.colourRef}</div>}</td><td>{r.process ?? "—"}</td>
                  <Figures t={totalsOf([r])} />
                </tr>
              )),
              <tr key={`${lot.dyeLotNo}-total`} className="tot"><td colSpan={hasRef ? 7 : 6} className="r">Lot wise total · {lot.dyeLotNo ?? "no dye lot"}</td><Figures t={lot.totals} /></tr>,
            ])}
            <tr className="tot"><td colSpan={hasRef ? 7 : 6} className="r">Grand total</td><Figures t={grand} /></tr>
          </tbody>
        </table>
        {data.note && <p style={{ fontSize: "9pt" }}>{data.note}</p>}
        <div className="sign"><div>Prepared by</div><div>Gate / driver</div><div>Received by</div></div>
      </div>
    </>
  );
}
