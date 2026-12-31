"use client";

/** What the lab found in a sample, for the customer: the newest figure of every test, and what was asked for and not tested. */

import { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import { formatDate } from "@/lib/format";
import { resultRows, testsMissing } from "@/lib/dyeing/sample-request";
import { fibreText } from "@/lib/dyeing/samples";
import type { SampleRow, TestRow } from "@/lib/dyeing/samples-server";

type Data = SampleRow & { history: TestRow[] };
const css = `
  *{box-sizing:border-box} html,body{margin:0;padding:0;background:#eceded;color:#000;font-family:Arial,Helvetica,sans-serif}
  .bar{display:flex;gap:12px;align-items:center;padding:10px 16px;background:#1b1f24;color:#fff;font-size:13px}
  .bar button{padding:6px 14px;border-radius:6px;border:0;background:#2563eb;color:#fff;font-weight:600;cursor:pointer}
  .page{width:210mm;min-height:297mm;margin:14px auto;background:#fff;padding:16mm} h1{font-size:16pt;font-weight:700;margin:6mm 0 4mm} .org{font-size:12pt;font-weight:700}
  .facts{display:grid;grid-template-columns:repeat(3,1fr);gap:4mm;font-size:10pt;margin-bottom:6mm} b.k{display:block;font-size:7.5pt;text-transform:uppercase;letter-spacing:.06em;color:#555}
  table{width:100%;border-collapse:collapse;font-size:10.5pt} th{text-align:left;font-size:8pt;text-transform:uppercase;border-bottom:1.5px solid #000;padding:2mm} td{border-bottom:.5px solid #999;padding:2.2mm 2mm}
  p{font-size:10pt} @page{size:A4;margin:0} @media print{html,body{background:#fff}.bar{display:none}.page{margin:0}}
`;

export default function SampleResults() {
  const id = String(useParams().id || "");
  const [s, setS] = useState<Data | null>(null);
  const [org, setOrg] = useState("");
  const [err, setErr] = useState("");
  useEffect(() => {
    fetch("/api/org/settings").then(r => (r.ok ? r.json() : null)).then(o => setOrg(o?.displayName || o?.name || "")).catch(() => {});
    fetch(`/api/customer-stock/samples/${id}`).then(async r => { const d = await r.json().catch(() => null); if (r.ok && d?.id) setS(d); else setErr(d?.error || "Could not load this sample"); }).catch(() => setErr("Could not load this sample"));
  }, [id]);
  if (!s) return <div style={{ padding: 40, fontFamily: "system-ui" }}>{err || "Loading…"}</div>;
  const rows = resultRows(s.history.map(h => ({ figures: h.figures, testDate: h.testDate, method: h.method })), fibreText), missing = testsMissing(s.askedTests, s.history.map(h => h.figures));
  const fact = (k: string, v: string | null | undefined) => (v ? <div><b className="k">{k}</b>{v}</div> : null);
  return (
    <>
      <style dangerouslySetInnerHTML={{ __html: css }} />
      <div className="bar"><button onClick={() => window.print()}>Print</button><span>{s.sampleNo}</span></div>
      <div className="page">
        <div className="org">{org}</div>
        <h1>Test results, sample {s.sampleNo}</h1>
        <div className="facts">
          {fact("Customer", s.partyName)}{fact("Your sample no.", s.customerRef)}{fact("Received", formatDate(s.receivedDate))}{fact("Fabric", s.itemName)}{fact("Buyer", s.brand)}{fact("Style", s.styleNo)}{fact("Order", s.orderRef)}
          {fact("Tested to", [s.testStandard, s.washTemp != null && `washed at ${s.washTemp} °C`].filter(Boolean).join(", "))}
        </div>
        {rows.length ? <table><thead><tr><th>Test</th><th>Result</th><th>Tested on</th><th>Method</th></tr></thead><tbody>{rows.map(r => <tr key={r.label}><td>{r.label}</td><td><b>{r.value}</b></td><td>{formatDate(r.testDate)}</td><td>{r.method ?? ""}</td></tr>)}</tbody></table> : <p>No figure has been recorded yet.</p>}
        {missing.length > 0 && <p>Asked for and not tested: {missing.join(", ")}.</p>}
        <p style={{ color: "#555" }}>These figures are for the piece received only.</p>
      </div>
    </>
  );
}
