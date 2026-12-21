"use client";

/**
 * Printable internal lot labels. One label per lot (or per pack), each carrying the lot's internal number as a Code 128
 * barcode so received goods can be scanned. Print with the browser's dialog set to the label size chosen here, no margins.
 * The supplier's own batch is printed as text, never as the barcode. Check a first label with a scanner before relying on it.
 */

import { useMemo, useState } from "react";
import { barcodeSvg } from "@/lib/barcode/code128";
import { LABEL_SIZES, expandLabels, lotBarcode, pickLabelSize, type LabelLot, type LabelSize } from "@/lib/inventory/lot-labels";
import { formatDate } from "@/lib/format";

export type LotLabelData = { title: string; lots: LabelLot[] };

const qtyText = (n: number) => String(Math.round(n * 1e5) / 1e5);

export function LotLabelSheet({ data, initialSize }: { data: LotLabelData; initialSize?: string }) {
  const [size, setSize] = useState<LabelSize>(pickLabelSize(initialSize));
  const [copies, setCopies] = useState("1");
  const [pack, setPack] = useState("");
  const dim = LABEL_SIZES[size];
  const labels = useMemo(() => expandLabels(data.lots, { copies: Number(copies) || 1, packSize: Number(pack) > 0 ? Number(pack) : null }), [data.lots, copies, pack]);
  const small = dim.h < 60;
  const moduleMm = size === "3x2" ? 0.26 : small ? 0.3 : 0.4;
  const barH = small ? 13 : 28;

  const css = `
    *{box-sizing:border-box}
    html,body{margin:0;padding:0;background:#eceded;color:#000;font-family:Arial,Helvetica,sans-serif}
    .bar{position:sticky;top:0;z-index:5;display:flex;flex-wrap:wrap;gap:12px;align-items:center;padding:10px 16px;background:#1b1f24;color:#fff;font-size:13px}
    .bar button{padding:6px 14px;border-radius:6px;border:0;background:#2563eb;color:#fff;font-weight:600;cursor:pointer}
    .bar select,.bar input{padding:4px 6px;border-radius:4px;border:1px solid #555;background:#fff;color:#000;font-size:13px}
    .bar input{width:64px}
    .label{width:${dim.w}mm;height:${dim.h}mm;margin:12px auto;background:#fff;padding:2.5mm 3mm;display:flex;flex-direction:column;gap:1mm;
      box-shadow:0 1px 3px rgba(0,0,0,.2);page-break-after:always;break-after:page;overflow:hidden}
    .item{font-size:${small ? 10 : 14}pt;font-weight:700;line-height:1.1;max-height:${small ? "9mm" : "18mm"};overflow:hidden}
    .meta{font-size:${small ? 7.5 : 9.5}pt;line-height:1.25;display:flex;flex-wrap:wrap;gap:0 4mm}
    .qty{font-weight:700}
    .bc{text-align:center;margin-top:auto}
    .bc svg{max-width:100%;height:auto}
    .hr{font-size:${small ? 9 : 12}pt;font-family:"Courier New",monospace;font-weight:700;letter-spacing:.04em}
    .err{font-size:8pt;color:#b00020;margin-top:auto}
    @page{size:${dim.w}mm ${dim.h}mm;margin:0}
    @media print{html,body{background:#fff}.bar{display:none}.label{margin:0;box-shadow:none}}
  `;

  return (
    <>
      <style dangerouslySetInnerHTML={{ __html: css }} />
      <div className="bar">
        <button onClick={() => window.print()}>Print {labels.length} label{labels.length === 1 ? "" : "s"}</button>
        <span>{data.title}</span>
        <label>Size <select value={size} onChange={e => setSize(e.target.value as LabelSize)}>{(Object.keys(LABEL_SIZES) as LabelSize[]).map(k => <option key={k} value={k}>{LABEL_SIZES[k].label}</option>)}</select></label>
        <label>Copies per lot <input type="number" min="1" max="50" value={copies} disabled={!!pack} onChange={e => setCopies(e.target.value)} /></label>
        <label>or one per pack of <input type="number" min="0" step="any" value={pack} placeholder="—" onChange={e => setPack(e.target.value)} /></label>
      </div>
      {labels.length === 0 && <div style={{ padding: 40 }}>Nothing to print.</div>}
      {labels.map((l, i) => {
        const bc = lotBarcode(l.lotNo);
        return (
          <div className="label" key={`${l.lotId}-${i}`}>
            <div className="item">{l.itemName}</div>
            <div className="meta">
              <span className="qty">{qtyText(l.qty)}{l.uom ? ` ${l.uom}` : ""}{l.copies > 1 && pack ? ` · pack ${l.copyNo}/${l.copies}` : ""}</span>
              {l.expiryDate && <span>Exp {formatDate(l.expiryDate)}</span>}
              {l.supplierBatchNo && <span>Batch {l.supplierBatchNo}</span>}
              {l.sourceLotNo && <span>Your lot {l.sourceLotNo}</span>}
              {l.ownerName ? <span>Owner {l.ownerName}</span> : l.supplierName ? <span>{l.supplierName}</span> : null}
            </div>
            {"values" in bc ? (
              <div className="bc">
                <div dangerouslySetInnerHTML={{ __html: barcodeSvg(bc.values, { moduleMm, heightMm: barH }) }} />
                <div className="hr">{l.lotNo}</div>
              </div>
            ) : <div className="err">{bc.error}</div>}
          </div>
        );
      })}
    </>
  );
}
