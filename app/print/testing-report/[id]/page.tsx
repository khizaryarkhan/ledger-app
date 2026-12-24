"use client";

/** The testing report the exporter receives. Results only: nothing about what went into the dye bath. */

import { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import { fmt, formatDate } from "@/lib/format";
import { PrintLetterhead } from "@/components/print-letterhead";
import { METRICS, metricsFor } from "@/lib/dyeing/testing";
import type { reportById, ReportHeader, ReportLine } from "@/lib/dyeing/testing-server";

type Data = Awaited<ReturnType<typeof reportById>>;

const css = `
  *{box-sizing:border-box}
  html,body{margin:0;padding:0;background:#eceded;color:#000;font-family:Arial,Helvetica,sans-serif}
  .bar{position:sticky;top:0;z-index:5;display:flex;gap:12px;align-items:center;padding:10px 16px;background:#1b1f24;color:#fff;font-size:13px}
  .bar button{padding:6px 14px;border-radius:6px;border:0;background:#2563eb;color:#fff;font-weight:600;cursor:pointer}
  .page{width:210mm;min-height:297mm;margin:14px auto;background:#fff;padding:12mm;box-shadow:0 1px 3px rgba(0,0,0,.2)}
  h1{font-size:18pt;margin:0 0 3mm}
  .meta{display:grid;grid-template-columns:repeat(3,1fr);gap:2mm 6mm;font-size:9.5pt;margin-bottom:5mm}
  .meta b{display:block;font-size:7pt;letter-spacing:.08em;text-transform:uppercase;color:#555}
  table{width:100%;border-collapse:collapse;font-size:9pt}
  th,td{border:.5px solid #777;padding:1.8mm;text-align:left;vertical-align:top}
  .result{margin-top:5mm;font-size:13pt;font-weight:700}
  .sm{font-size:8pt;color:#333;margin-top:4mm}
  .sign{display:grid;grid-template-columns:1fr 1fr;gap:12mm;margin-top:18mm;font-size:9pt}
  .sign div{border-top:.5px solid #000;padding-top:1.5mm}
  @page{size:A4;margin:0}
  @media print{html,body{background:#fff}.bar{display:none}.page{margin:0;box-shadow:none}}
`;

export default function PrintTestingReportPage() {
  const id = String(useParams().id || "");
  const [report, setReport] = useState<Data | null>(null);
  const [err, setErr] = useState("");
  useEffect(() => {
    fetch(`/api/customer-stock/testing-reports?id=${id}`)
      .then(async r => { const d = await r.json().catch(() => null); if (r.ok && d?.id) setReport(d); else setErr(d?.error || "Could not load this report"); })
      .catch(() => setErr("Could not load this report"));
  }, [id]);
  if (err) return <div style={{ padding: 40, fontFamily: "system-ui" }}>{err}</div>;
  if (!report) return <div style={{ padding: 40, fontFamily: "system-ui", color: "#6b7280" }}>Loading…</div>;

  const head = report.header as ReportHeader;
  const lines = report.lines as ReportLine[];
  const meta: [string, string][] = [
    ["Customer", head.partyName], ["Colour", head.shade], ["Colour standard", head.colourRef ?? "—"],
    ["Lot no.", head.dyeLotNo], ["Process", head.process ?? "—"], ["Machine", head.machines.join(", ")],
    ["Report", `${report.reportNo}${report.revision > 1 ? ` · re-test v${report.revision}` : ""}`], ["Test date", formatDate(report.testDate)], ["Tested by", report.testedBy ?? "—"],
  ];

  // Only the methods for figures that were actually recorded.
  const has = (...keys: string[]) => lines.some(l => keys.some(k => l.figures[k] != null));
  const methods = [
    has("shrinkL", "shrinkW") ? "dimensional change AATCC TM135 (ISO 6330 and ISO 5077)" : null,
    has("washChange", "washStain") ? "colour fastness to washing ISO 105-C06" : null,
    has("rubDry", "rubWet") ? "to rubbing ISO 105-X12" : null,
    has("ph") ? "core pH AATCC TM81" : null,
  ].filter(Boolean);

  return (
    <>
      <style dangerouslySetInnerHTML={{ __html: css }} />
      <div className="bar"><button onClick={() => window.print()}>Print</button><span>Testing report · {report.reportNo} v{report.revision}</span></div>
      <div className="page">
        <PrintLetterhead from={report.from} />
        <h1>Testing report</h1>
        <div className="meta">{meta.map(([k, v]) => <div key={k}><b>{k}</b>{v}</div>)}</div>
        <table>
          <thead><tr><th>Test</th>{lines.map(l => <th key={l.lotId}>{l.label}</th>)}</tr></thead>
          <tbody>
            <tr><td>Required GSM / width</td>{lines.map(l => <td key={l.lotId}>{l.trim ? "—" : [l.reqGsm ? fmt.qty(l.reqGsm) : "—", l.reqWidth ? `${fmt.qty(l.reqWidth)}" ${l.reqWidthForm ?? ""}` : "—"].join(" / ")}</td>)}</tr>
            {METRICS.filter(m => lines.some(l => metricsFor(l.trim).includes(m))).map(m => (
              <tr key={m.key}><td>{m.label}</td>{lines.map(l => <td key={l.lotId}>{l.figures[m.key] == null ? "—" : fmt.qty(l.figures[m.key]!)}</td>)}</tr>
            ))}
          </tbody>
        </table>
        <div className="result">Result: {report.result}{report.concessionReason ? " (accepted by concession)" : ""}</div>
        {report.concessionReason && <p style={{ fontSize: "9.5pt" }}>Concession: {report.concessionReason}</p>}
        {lines.some(l => l.failures.length) && <ul style={{ fontSize: "9pt" }}>{lines.filter(l => l.failures.length).map(l => <li key={l.lotId}>{l.label}: {l.failures.join("; ")}</li>)}</ul>}
        {report.note && <p style={{ fontSize: "9.5pt" }}>{report.note}</p>}
        {methods.length > 0 && <p className="sm">Methods: {methods.join("; ")}.{has("washChange", "washStain", "rubDry", "rubWet") ? " Grades are on the grey scale, 5 is best." : ""}{has("shrinkL", "shrinkW") ? " A minus change means the fabric shrank." : ""}</p>}
        <div className="sign"><div>Tested by</div><div>Approved by</div></div>
      </div>
    </>
  );
}
