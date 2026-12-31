"use client";

/** The dye lot's job card: travels with the goods. The fabric, one block per batch with its weigh-out, and boxes to write in. No prices. */

import { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import { fmt, formatDate } from "@/lib/format";
import { LAB_DIP_LABELS, type LabDip } from "@/lib/dyeing/dye-lot";
import { STEP_LABELS } from "@/lib/dyeing/routes";
import type { dyeLotDetail } from "@/lib/dyeing/dye-lot-server";

type Data = Awaited<ReturnType<typeof dyeLotDetail>>;

const css = `
  *{box-sizing:border-box}
  html,body{margin:0;padding:0;background:#eceded;color:#000;font-family:Arial,Helvetica,sans-serif}
  .bar{position:sticky;top:0;z-index:5;display:flex;gap:12px;align-items:center;padding:10px 16px;background:#1b1f24;color:#fff;font-size:13px}
  .bar button{padding:6px 14px;border-radius:6px;border:0;background:#2563eb;color:#fff;font-weight:600;cursor:pointer}
  .page{width:210mm;min-height:297mm;margin:14px auto;background:#fff;padding:12mm;box-shadow:0 1px 3px rgba(0,0,0,.2)}
  h1{font-size:18pt;margin:0}
  h2{font-size:11pt;margin:5mm 0 2mm;border-bottom:1.5px solid #000;padding-bottom:1mm}
  .big{display:grid;grid-template-columns:1fr 1fr 1fr;border:1.5px solid #000;margin-top:4mm}
  .big div{padding:2.5mm 3mm;border-left:1px solid #000}
  .big div:first-child{border-left:0}
  b.k{display:block;font-size:7pt;letter-spacing:.08em;text-transform:uppercase;color:#555;margin-bottom:1mm}
  .v{font-size:15pt;font-weight:700;word-break:break-word}
  .meta{display:flex;flex-wrap:wrap;gap:2mm 8mm;font-size:9.5pt;margin-top:3mm}
  table{width:100%;border-collapse:collapse;font-size:9pt}
  th{text-align:left;font-size:7.5pt;letter-spacing:.05em;text-transform:uppercase;border-bottom:1px solid #000;padding:1mm}
  td{border-bottom:.5px solid #999;padding:1.2mm}
  .r{text-align:right}
  .batch{break-inside:avoid}
  .write td{height:9mm}
  @page{size:A4;margin:0}
  @media print{html,body{background:#fff}.bar{display:none}.page{margin:0;box-shadow:none}}
`;

const size = (gsm: number | null, width: number | null, form: string | null) =>
  [gsm ? `${fmt.qty(gsm)} gsm` : null, width ? `${fmt.qty(width)}" ${form ?? ""}` : null].filter(Boolean).join(" · ") || "—";

export default function PrintDyeLotPage() {
  const id = String(useParams().id || "");
  const [lot, setLot] = useState<Data | null>(null);
  const [err, setErr] = useState("");
  useEffect(() => {
    fetch(`/api/customer-stock/dye-lots/${id}`)
      .then(async r => { const d = await r.json().catch(() => null); if (r.ok && d?.id) setLot(d); else setErr(d?.error || "Could not load this job card"); })
      .catch(() => setErr("Could not load this job card"));
  }, [id]);
  if (err) return <div style={{ padding: 40, fontFamily: "system-ui" }}>{err}</div>;
  if (!lot) return <div style={{ padding: 40, fontFamily: "system-ui", color: "#6b7280" }}>Loading…</div>;

  const nameOf = new Map(lot.lines.map(l => [l.lotId, l.label]));
  const batches = lot.batches.filter(b => b.status !== "Cancelled");
  const finishes = [...new Set(lot.lines.flatMap(l => l.finishes ?? []))];
  const refs = (pick: (l: Data["lines"][number]) => string | null) => [...new Set(lot.lines.map(pick).filter(Boolean))].join(", ");

  return (
    <>
      <style dangerouslySetInnerHTML={{ __html: css }} />
      <div className="bar"><button onClick={() => window.print()}>Print</button><span>Job card · {lot.dyeLotNo}</span></div>
      <div className="page">
        <h1>Dye lot {lot.dyeLotNo}</h1>
        <div>{lot.partyName}</div>
        <div className="big">
          <div><b className="k">Colour</b><span className="v">{lot.shade}</span>{lot.colourRef && <div style={{ fontSize: "9pt" }}>{lot.colourRef}</div>}</div>
          <div><b className="k">Process</b><span className="v">{lot.processes?.join(" + ") ?? "—"}</span></div>
          <div><b className="k">Expected Completion Date</b><span className="v">{lot.expectedDate ? formatDate(lot.expectedDate) : "—"}</span></div>
        </div>
        <div className="meta">
          <span>Lab dip: {lot.labDip ? LAB_DIP_LABELS[lot.labDip as LabDip] : "—"}</span>
          {finishes.length > 0 && <span>Treatments: {lot.lines.filter(l => l.finishes.length).map(l => `${l.label}: ${l.finishes.join(", ")}`).join("; ")}</span>}
          {refs(l => l.styleNo) && <span>Style: {refs(l => l.styleNo)}</span>}
          {refs(l => l.pdoNo) && <span>PDO: {refs(l => l.pdoNo)}</span>}
          {refs(l => l.gatePassNo) && <span>Gate pass: {refs(l => l.gatePassNo)}</span>}
        </div>

        <h2>Fabric</h2>
        <table>
          <thead><tr><th>Material</th><th className="r">Rolls</th><th className="r">Kg</th><th>Grey</th><th>Required</th></tr></thead>
          <tbody>
            {lot.lines.map(l => (
              <tr key={l.lotId}>
                <td>{l.itemName} <small>{l.lotNo}</small></td><td className="r">{l.takenRolls ?? "—"}</td><td className="r">{fmt.qty(l.takenKg)}</td>
                <td>{size(l.greyGsm, l.greyWidth, l.greyWidthForm)}</td><td>{size(l.reqGsm, l.reqWidth, l.reqWidthForm)}</td>
              </tr>
            ))}
            <tr><td><strong>Total</strong></td><td className="r"><strong>{lot.rolls || "—"}</strong></td><td className="r"><strong>{fmt.qty(lot.kg)}</strong></td><td /><td /></tr>
          </tbody>
        </table>

        <h2>Route</h2>
        <table className="write">
          <tbody>{lot.lines.map(l => (
            <tr key={l.lotId}><td style={{ width: "28%" }}>{l.label}</td>{l.route.map(s => <td key={s} style={{ border: ".5px solid #999", verticalAlign: "top", fontSize: "8pt" }}>{STEP_LABELS[s]}</td>)}</tr>
          ))}</tbody>
        </table>

        {batches.length === 0 && <p style={{ fontSize: "9pt" }}>No batches planned yet.</p>}
        {batches.map(b => {
          const ratio: number | null = b.liquorRatio ?? b.formula?.mediumRatio ?? null;
          return (
          <div key={b.id} className="batch">
            <h2>{b.label} · {b.batchNo} · {b.machine}</h2>
            <div className="meta">
              <span>Weight: {fmt.qty(b.qty)} kg</span>
              <span>Liquor ratio: {ratio ? `1:${fmt.qty(ratio)}` : "—"}</span>
              <span>Water: {ratio ? `${fmt.qty(Math.round(b.qty * ratio))} L` : "—"}</span>
              <span>{b.shares.map(s => `${nameOf.get(s.lotId) ?? "Line"} ${s.rolls != null ? `${s.rolls} rolls ` : ""}${fmt.qty(s.kg)} kg`).join(" · ")}</span>
            </div>
            {b.formula?.lines?.length ? (
              <table style={{ marginTop: "2mm" }}>
                <thead><tr><th>Step</th><th>Ingredient ({b.formula.code} v{b.formula.version})</th><th className="r">Weigh</th><th>Weighed by</th></tr></thead>
                <tbody>{b.formula.lines.map((f: any, i: number) => (
                  <tr key={i}><td>{f.step ?? ""}</td><td>{f.itemName}</td><td className="r">{fmt.qty(f.qty)} {f.baseUom ?? ""}</td><td /></tr>
                ))}</tbody>
              </table>
            ) : null}
            {(b.shadeChecks.length > 0 || b.additions.length > 0) && (
              <p style={{ fontSize: "8.5pt", margin: "2mm 0 0" }}>
                Dye bath record (internal): {[b.shadeChecks.length ? `colour ${b.shadeChecks.join(", ")}` : null,
                  ...b.additions.map(a => `added ${fmt.qty(a.qty)} ${a.baseUom ?? ""} ${a.itemName}`)].filter(Boolean).join("; ")}
              </p>
            )}
            <table className="write" style={{ marginTop: "2mm" }}>
              <thead><tr><th>Operator</th><th>Start</th><th>End</th><th style={{ width: "45%" }}>Additions and notes</th></tr></thead>
              <tbody><tr><td>{b.operator ?? ""}</td><td /><td /><td /></tr></tbody>
            </table>
          </div>
          );
        })}

        <h2>Result</h2>
        <table className="write">
          <thead><tr><th>Material</th><th>Finished rolls</th><th>Finished kg</th><th>GSM</th><th>Width</th><th>Shrinkage L × W</th><th>Colour check</th></tr></thead>
          <tbody>{lot.lines.map(l => <tr key={l.lotId}><td>{l.label}</td><td /><td /><td /><td /><td /><td /></tr>)}</tbody>
        </table>
      </div>
    </>
  );
}
