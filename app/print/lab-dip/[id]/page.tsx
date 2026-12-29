"use client";

/** The lab's weighing sheet for one lab dip: grams, and millilitres of the prepared solution, worked out without rounding. */

import { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import { formatDate } from "@/lib/format";
import { bathMl, dipName, labAmount, labFigure } from "@/lib/dyeing/lab-dips";
import type { AnswerState } from "@/lib/dyeing/lab-dips-server";

const css = `
  *{box-sizing:border-box}
  html,body{margin:0;padding:0;background:#eceded;color:#000;font-family:Arial,Helvetica,sans-serif}
  .bar{position:sticky;top:0;display:flex;gap:12px;align-items:center;padding:10px 16px;background:#1b1f24;color:#fff;font-size:13px}
  .bar button{padding:6px 14px;border-radius:6px;border:0;background:#2563eb;color:#fff;font-weight:600;cursor:pointer}
  .page{width:148mm;min-height:200mm;margin:14px auto;background:#fff;padding:10mm;box-shadow:0 1px 3px rgba(0,0,0,.2)}
  h1{font-size:15pt;margin:0 0 1mm} .sub{font-size:11pt;margin:0 0 5mm}
  .facts{display:grid;grid-template-columns:repeat(3,1fr);gap:3mm;font-size:10pt;margin-bottom:5mm}
  b.k{display:block;font-size:7pt;letter-spacing:.08em;text-transform:uppercase;color:#555;margin-bottom:1mm}
  table{width:100%;border-collapse:collapse;font-size:10pt}
  th{text-align:left;font-size:7.5pt;text-transform:uppercase;border-bottom:1.5px solid #000;padding:1.5mm}
  td{border-bottom:.5px solid #999;padding:2.5mm 1.5mm} th.n,td.n{text-align:right;white-space:nowrap} td.w{font-size:12pt;font-weight:700}
  .tick{width:6mm;height:6mm;border:1px solid #000;display:inline-block}
  @page{size:A5;margin:0}
  @media print{html,body{background:#fff}.bar{display:none}.page{margin:0;box-shadow:none}}
`;

export default function LabDipSheet() {
  const id = String(useParams().id || "");
  const [d, setD] = useState<AnswerState | null>(null);
  const [err, setErr] = useState("");
  useEffect(() => {
    fetch(`/api/customer-stock/lab-dips/${id}`).then(async r => { const x = await r.json().catch(() => null); if (r.ok && x?.dip) setD(x); else setErr(x?.error || "Could not load this lab dip"); }).catch(() => setErr("Could not load this lab dip"));
  }, [id]);
  if (!d) return <div style={{ padding: 40, fontFamily: "system-ui" }}>{err || "Loading…"}</div>;
  const r = d.dip.recipe, water = bathMl(r);
  return (
    <>
      <style dangerouslySetInnerHTML={{ __html: css }} />
      <div className="bar"><button onClick={() => window.print()}>Print</button><span>{d.sampleNo} · {dipName(d.dip)}</span></div>
      <div className="page">
        <h1>Lab dip {d.sampleNo}, round {d.dip.round}, option {d.dip.option}</h1>
        <p className="sub">{d.colour}</p>
        <div className="facts">
          <div><b className="k">Fabric</b>{d.fabric ?? "Lab's own fabric"}</div>
          <div><b className="k">Piece</b>{labFigure(r.grams)} g</div>
          <div><b className="k">Bath</b>{water ? `${labFigure(water)} ml, 1 to ${labFigure(r.ratio!)}` : "Not given"}</div>
        </div>
        <table>
          <thead><tr><th>Item</th><th className="n">Amount</th><th className="n">Weigh</th><th className="n">Or solution</th><th className="n">Done</th></tr></thead>
          <tbody>
            {r.lines.map((l, i) => {
              const x = labAmount(l, r);
              return (
                <tr key={i}>
                  <td>{l.itemName}{l.step && <div style={{ fontSize: "8pt", color: "#555" }}>{l.step}</div>}</td>
                  <td className="n">{labFigure(l.amount)}{l.basis === "pct_weight" ? "%" : ` ${l.unit ?? l.uom ?? ""}/l`}</td>
                  <td className="n w">{x.other ?? (x.grams != null ? `${labFigure(x.grams)} g` : x.ml != null ? `${labFigure(x.ml)} ml` : "")}</td>
                  <td className="n">{x.grams != null && x.ml != null ? `${labFigure(x.ml)} ml at ${labFigure(l.stockPct!)}%` : ""}</td>
                  <td className="n"><span className="tick" /></td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {d.dip.note && <p style={{ fontSize: "10pt" }}>Note: {d.dip.note}</p>}
        {d.dip.sentDate && <p style={{ fontSize: "9pt", color: "#555" }}>Sent {formatDate(d.dip.sentDate)}</p>}
      </div>
    </>
  );
}
