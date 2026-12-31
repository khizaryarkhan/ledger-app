"use client";

/** The approval card (A6): what the customer approved, with a QR code that opens receiving. One picture, to print or to send by phone. */

import { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import QRCode from "qrcode";
import { formatDate } from "@/lib/format";
import { CARD_PATH } from "@/lib/dyeing/approval-gate";
import type { PrintCard } from "@/lib/dyeing/approval-card-server";

const css = `
  *{box-sizing:border-box} html,body{margin:0;padding:0;background:#eceded;color:#000;font-family:Arial,Helvetica,sans-serif}
  .bar{display:flex;gap:12px;align-items:center;padding:10px 16px;background:#1b1f24;color:#fff;font-size:13px}
  .bar button,.bar a{padding:6px 14px;border-radius:6px;border:0;background:#2563eb;color:#fff;font:600 13px Arial;cursor:pointer;text-decoration:none}
  img{display:block;width:148mm;height:105mm;margin:14px auto;background:#fff;box-shadow:0 1px 3px rgba(0,0,0,.2)}
  @page{size:A6 landscape;margin:0}
  @media print{html,body{background:#fff}.bar{display:none}img{margin:0;box-shadow:none}}
`;
const W = 1480, H = 1050, LEFT = 70, TEXT = 780;   // ten dots to the millimetre

/** The text cut to as many lines as given, the last one ending in … when there was more. */
function lines(g: CanvasRenderingContext2D, text: string, most: number) {
  const out: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/)) {
    const next = line ? `${line} ${word}` : word;
    if (g.measureText(next).width <= TEXT || !line) line = next; else { out.push(line); line = word; }
  }
  if (line) out.push(line);
  const fit = (s: string, more: boolean) => { if (g.measureText(s).width <= TEXT && !more) return s; while (s && g.measureText(`${s}…`).width > TEXT) s = s.slice(0, -1); return `${s}…`; };
  return out.slice(0, most).map((s, i) => fit(s, i === most - 1 && out.length > most));
}

async function draw(c: PrintCard) {
  const canvas = document.createElement("canvas");
  canvas.width = W; canvas.height = H;
  const g = canvas.getContext("2d")!;
  g.fillStyle = "#fff"; g.fillRect(0, 0, W, H); g.fillStyle = "#000";
  let y = 110;
  g.font = "bold 40px Arial"; g.fillText("APPROVED COLOUR", LEFT, y);
  const put = (label: string, text: string, size: number, most: number) => {
    y += 44; g.fillStyle = "#555"; g.font = "bold 24px Arial"; g.fillText(label.toUpperCase(), LEFT, y);
    g.fillStyle = "#000"; g.font = `bold ${size}px Arial`;
    for (const l of lines(g, text, most)) { y += size * 1.2; g.fillText(l, LEFT, y); }
  };
  put("Colour", c.shade, 64, 2);
  if (c.colourRef) put("Standard", c.colourRef, 38, 1);
  put("Fabric", c.fabric, 38, 2);
  if (c.covers.length) put("Also good for", c.covers.join(", "), 30, 2);
  put("Customer", c.partyName, 38, 1);
  put("Approved on", formatDate(c.approvedOn), 38, 1);
  const qr = document.createElement("canvas");
  await QRCode.toCanvas(qr, `${window.location.origin}${CARD_PATH}${c.code}`, { margin: 2, width: 520, errorCorrectionLevel: "M" });
  g.drawImage(qr, 900, 150);
  g.textAlign = "center"; g.font = "bold 60px Arial"; g.fillText(c.approvalNo, 1160, 750);
  g.font = "28px Arial"; g.fillStyle = "#555"; g.fillText("Scan when this fabric arrives", 1160, 805);
  g.fillText("Judge the colour on the swatch", 1160, 845);
  return canvas.toDataURL("image/png");
}

export default function ApprovalCardPrint() {
  const id = String(useParams().id || "");
  const [card, setCard] = useState<{ no: string; src: string } | null>(null);
  const [err, setErr] = useState("");
  useEffect(() => {
    (async () => {
      const r = await fetch(`/api/customer-stock/approval-card?id=${id}`), d = await r.json().catch(() => null);
      if (!r.ok || !d?.code) return setErr(d?.error || "Could not load this card");
      setCard({ no: d.approvalNo, src: await draw(d) });
    })().catch(() => setErr("Could not load this card"));
  }, [id]);
  if (!card) return <div style={{ padding: 40, fontFamily: "system-ui" }}>{err || "Loading…"}</div>;
  return (
    <>
      <style dangerouslySetInnerHTML={{ __html: css }} />
      <div className="bar"><button onClick={() => window.print()}>Print</button><a href={card.src} download={`${card.no}.png`}>Download as a picture</a><span>{card.no}</span></div>
      <img src={card.src} alt={`Approval card ${card.no}`} />
    </>
  );
}
