"use client";

/**
 * Printable weigh-out (dispensing) sheet of one machine load: what to measure out, step by step, the quantities frozen when the
 * formula was put on the load, and the lots to take first. Blank columns for the actual weight and the initials of whoever
 * measured it. Nothing here reserves or consumes stock.
 */

import { fmt, formatDate } from "@/lib/format";
import { groupBySteps, BASIS_LABEL, type Basis } from "@/lib/formulas/formula";

export type WeighOutData = {
  load: { id: string; batchNo: string | null; status: string; machine: string; customer: string | null; plannedQty: number; plannedStart: string | null };
  formula: { code: string; version: number; name: string; loadQty: number; loadUom: string | null; mediumLitres: number | null; takenAt: string };
  lines: {
    itemId: string; itemName: string; step: string | null; basis: Basis; amount: number; unit: string | null; sortOrder: number; qty: number; baseUom: string | null;
    available: number; short: number; suggested: { lotId: string; lotNo: string | null; expiryDate: string | null; qty: number }[];
  }[];
};

const css = `
  *{box-sizing:border-box}
  html,body{margin:0;padding:0;background:#eceded;color:#000;font-family:Arial,Helvetica,sans-serif}
  .bar{position:sticky;top:0;z-index:5;display:flex;gap:12px;align-items:center;padding:10px 16px;background:#1b1f24;color:#fff;font-size:13px}
  .bar button{padding:6px 14px;border-radius:6px;border:0;background:#2563eb;color:#fff;font-weight:600;cursor:pointer}
  .page{width:210mm;min-height:297mm;margin:14px auto;background:#fff;padding:12mm;box-shadow:0 1px 3px rgba(0,0,0,.2)}
  h1{font-size:18pt;margin:0 0 2mm}
  .meta{display:grid;grid-template-columns:repeat(3,1fr);gap:2mm 6mm;font-size:9.5pt;margin-bottom:6mm}
  .meta b{display:block;font-size:7pt;letter-spacing:.08em;text-transform:uppercase;color:#555}
  table{width:100%;border-collapse:collapse;font-size:9.5pt;margin-bottom:5mm}
  th{text-align:left;font-size:7.5pt;letter-spacing:.06em;text-transform:uppercase;color:#444;border-bottom:1.5px solid #000;padding:1.5mm}
  td{border-bottom:.5px solid #999;padding:2mm 1.5mm;vertical-align:top}
  .r{text-align:right;font-variant-numeric:tabular-nums}
  .step{font-size:10.5pt;font-weight:700;margin:4mm 0 1mm}
  .short{color:#b00020;font-weight:700}
  .blank{width:28mm}
  .sm{font-size:8.5pt;color:#333}
  @page{size:A4;margin:0}
  @media print{html,body{background:#fff}.bar{display:none}.page{margin:0;box-shadow:none}}
`;

export function WeighOutSheet({ data }: { data: WeighOutData }) {
  const { load, formula, lines } = data;
  const groups = groupBySteps(lines);
  return (
    <>
      <style dangerouslySetInnerHTML={{ __html: css }} />
      <div className="bar"><button onClick={() => window.print()}>Print</button><span>Weigh-out sheet · {load.batchNo ?? "batch"}</span></div>
      <div className="page">
        <h1>Weigh-out sheet</h1>
        <div className="meta">
          <div><b>Batch</b>{load.batchNo ?? "—"}</div>
          <div><b>Machine</b>{load.machine}</div>
          <div><b>Planned day</b>{load.plannedStart ? formatDate(load.plannedStart) : "—"}</div>
          <div><b>Formula</b>{formula.code} v{formula.version} · {formula.name}</div>
          <div><b>Batch</b>{fmt.qty(formula.loadQty)} {formula.loadUom ?? ""}</div>
          <div><b>Customer</b>{load.customer ?? "Own stock"}</div>
          {formula.mediumLitres != null && <div><b>Medium</b>{fmt.qty(formula.mediumLitres)} L</div>}
          <div><b>Quantities fixed on</b>{formatDate(formula.takenAt.slice(0, 10))}</div>
        </div>
        {groups.map((g, gi) => (
          <div key={gi}>
            <div className="step">{g.step ?? "Ingredients"}</div>
            <table>
              <thead><tr><th>Ingredient</th><th>Given as</th><th className="r">Required</th><th>Take from lot</th><th className="blank">Weighed</th><th className="blank">By</th></tr></thead>
              <tbody>
                {g.lines.map((l, i) => (
                  <tr key={i}>
                    <td>{l.itemName}</td>
                    <td className="sm">{fmt.qty(l.amount)} {l.basis === "pct_weight" ? "%" : `${l.unit ?? l.baseUom ?? ""}/L`}<br />{BASIS_LABEL[l.basis]}</td>
                    <td className="r"><b>{fmt.qty(l.qty)}</b> {l.baseUom ?? ""}</td>
                    <td className="sm">
                      {l.suggested.length ? l.suggested.map((s, k) => <div key={k}>{s.lotNo ?? "lot"} · {fmt.qty(s.qty)}{s.expiryDate ? ` · exp ${formatDate(s.expiryDate)}` : ""}</div>) : <span className="short">none in stock</span>}
                      {l.short > 0 && l.suggested.length > 0 && <div className="short">Short by {fmt.qty(l.short)} {l.baseUom ?? ""}</div>}
                    </td>
                    <td />
                    <td />
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ))}
        <p className="sm">Lots are suggested earliest-expiry first from stock that is free (not held by an order). Suggesting a lot does not reserve it.</p>
      </div>
    </>
  );
}
