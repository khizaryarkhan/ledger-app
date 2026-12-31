"use client";

/** The charts of a PAX report. One measure at a time, one axis, the same colour for the same name; every chart has its table a click away. */

import { useState, type ReactNode } from "react";
import { datasetOf } from "@/lib/pax/dyeing/catalog";
import type { Column, Report } from "@/lib/pax/dyeing/engine";
import { shown } from "@/components/pax/format";

export const SERIES = 6;
const colour = (i: number) => `var(--viz-${i + 1})`;
type Point = { name: string; series: string; value: number | null; row: number };

/** Standard and actual belong side by side: either of them draws both. */
export function pairOf(r: Report, m: number): [number, number] | null {
  const at = (k: string) => r.columns.findIndex(c => c.key === k), pair: [number, number] = [at("standard"), at("actual")];
  return (r.request.groupBy ?? []).length === 1 && pair.every(i => i >= 0) && pair.includes(m) ? pair : null;
}

/** The rows as points of one measure. A second split becomes the series. */
function pointsOf(r: Report, m: number): { points: Point[]; names: string[]; series: string[]; hidden: number } {
  const pair = pairOf(r, m);
  if (pair) {
    const points = r.rows.flatMap((x, row) => pair.map(i => ({ name: String(x.cells[0] ?? ""), series: r.columns[i].label, value: x.cells[i] as number | null, row })));
    return { points, names: [...new Set(points.map(p => p.name))], series: pair.map(i => r.columns[i].label), hidden: 0 };
  }
  const splits = r.request.groupBy ?? [], two = splits.length > 1, time = ["day", "week", "month"].findIndex(x => x === splits[0] || x === splits[1]) >= 0;
  // Time always runs along the axis, whichever way round it was asked.
  const swap = two && time && !["day", "week", "month"].includes(splits[0]);
  const points = r.rows.map((x, row) => ({ name: String(x.cells[swap ? 1 : 0] ?? ""), series: two ? String(x.cells[swap ? 0 : 1] ?? "") : "", value: x.cells[m] as number | null, row }));
  const size = new Map<string, number>();
  for (const p of points) size.set(p.series, (size.get(p.series) ?? 0) + Math.abs(p.value ?? 0));
  const all = [...size].sort((a, b) => b[1] - a[1]).map(x => x[0]), series = all.slice(0, SERIES);
  return { points: points.filter(p => series.includes(p.series)), names: [...new Set(points.map(p => p.name))], series, hidden: all.length - series.length };
}

function Legend({ series, extra }: { series: string[]; extra?: ReactNode }) {
  return series.length > 1 ? <ul className="mb-2 flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-stone-300">{series.map((s, i) => <li key={s} className="inline-flex items-center gap-1.5"><span aria-hidden className="h-2.5 w-2.5 rounded-sm" style={{ background: colour(i) }} />{s}</li>)}{extra}</ul> : null;
}
const Hidden = ({ n }: { n: number }) => (n > 0 ? <p className="mt-2 text-[12px] text-stone-400">{n} more {n === 1 ? "is" : "are"} in the table.</p> : null);

export function Bars({ r, m, onPick }: { r: Report; m: number; onPick: (row: number) => void }) {
  const { points, names, series, hidden } = pointsOf(r, m), c = r.columns[m], max = Math.max(...points.map(p => Math.abs(p.value ?? 0)), 0) || 1, below = points.some(p => (p.value ?? 0) < 0);
  return (
    <div>
      <Legend series={series} />
      <ul className="space-y-2">{names.map(name => (
        <li key={name} className="grid items-center gap-x-3 gap-y-1 text-[12px] sm:grid-cols-[minmax(5rem,11rem)_1fr]">
          <span className="truncate text-stone-300 sm:text-right" title={name}>{name}</span>
          <div className="space-y-0.5">{points.filter(p => p.name === name).map(p => {
            const share = (Math.abs(p.value ?? 0) / max) * (below ? 50 : 100), minus = (p.value ?? 0) < 0;
            return (
              <button key={p.series} type="button" onClick={() => onPick(p.row)} title={`${name}${p.series ? `, ${p.series}` : ""}: ${shown(p.value, c)}`} className="group flex w-full items-center gap-2 text-left">
                <span className="relative block h-4 flex-1">
                  {below && <span aria-hidden className="absolute inset-y-0 left-1/2 w-px bg-stone-600" />}
                  <span className="absolute inset-y-0 rounded-r group-hover:opacity-80" style={{ background: colour(series.indexOf(p.series)), width: `${share}%`, minWidth: p.value ? 2 : 0, ...(below ? (minus ? { right: "50%", borderRadius: "4px 0 0 4px" } : { left: "50%" }) : { left: 0 }) }} />
                </span>
                <span className="w-20 flex-shrink-0 tabular-nums sm:w-24 text-stone-200">{shown(p.value, c)}</span>
              </button>
            );
          })}</div>
        </li>
      ))}</ul>
      <Hidden n={hidden} />
    </div>
  );
}

const W = 720, H = 240, L = 56, R = 12, T = 12, B = 26;
const nice = (max: number) => { const p = 10 ** Math.floor(Math.log10(max || 1)); return [1, 2, 2.5, 5, 10].map(k => k * p).find(k => k >= max) ?? max; };
export function Line({ r, m }: { r: Report; m: number }) {
  const { points, names, series, hidden } = pointsOf(r, m), c = r.columns[m], [at, setAt] = useState<number | null>(null);
  const xs = [...names].sort(), values = points.map(p => p.value ?? 0), top = nice(Math.max(...values, 0)), low = Math.min(...values, 0) < 0 ? -nice(-Math.min(...values)) : 0;
  const x = (i: number) => L + (xs.length < 2 ? (W - L - R) / 2 : (i / (xs.length - 1)) * (W - L - R)), y = (v: number) => T + (1 - (v - low) / (top - low || 1)) * (H - T - B);
  const of = (s: string) => xs.map(name => points.find(p => p.name === name && p.series === s)?.value ?? null);
  const every = Math.max(1, Math.ceil(xs.length / 8));
  return (
    <div>
      <Legend series={series} />
      <div className="relative overflow-x-auto">
        <svg viewBox={`0 0 ${W} ${H}`} className="w-full min-w-[420px]" role="img" aria-label={`${r.title}: ${c.label}. The table has every figure.`} onMouseLeave={() => setAt(null)}
          onMouseMove={e => { const b = e.currentTarget.getBoundingClientRect(), px = ((e.clientX - b.left) / b.width) * W; setAt(Math.max(0, Math.min(xs.length - 1, Math.round(((px - L) / (W - L - R)) * (xs.length - 1) || 0)))); }}>
          {[low, (low + top) / 2, top].map(v => <g key={v}><line x1={L} x2={W - R} y1={y(v)} y2={y(v)} className="stroke-stone-800" /><text x={L - 6} y={y(v) + 4} textAnchor="end" className="fill-stone-400 text-[11px] tabular-nums">{shown(v, c)}</text></g>)}
          {xs.map((n, i) => (i % every === 0 ? <text key={n} x={x(i)} y={H - 8} textAnchor="middle" className="fill-stone-400 text-[11px]">{n}</text> : null))}
          {at != null && <line x1={x(at)} x2={x(at)} y1={T} y2={H - B} className="stroke-stone-600" />}
          {series.map((s, k) => {
            const v = of(s);
            // A period with nothing on record breaks the line: joining across it would invent a figure.
            const d = v.map((n, i) => (n == null ? "" : `${i > 0 && v[i - 1] != null ? "L" : "M"}${x(i)},${y(n)}`)).join("");
            return <g key={s}><path d={d} fill="none" stroke={colour(k)} strokeWidth={2} strokeLinejoin="round" />{v.map((n, i) => (n != null && (at === i || xs.length < 14) ? <circle key={i} cx={x(i)} cy={y(n)} r={4} fill={colour(k)} className="stroke-stone-900" strokeWidth={2} /> : null))}</g>;
          })}
        </svg>
        <p aria-live="off" className="min-h-[1.25rem] text-[12px] text-stone-300">{at == null ? "Move over the chart to read a point." : <><b className="text-stone-100">{xs[at]}</b> {series.map(s => `${s ? `${s}: ` : ""}${shown(of(s)[at], c)}`).join(" · ")}</>}</p>
      </div>
      <Hidden n={hidden} />
    </div>
  );
}

export function Pie({ r, m, onPick }: { r: Report; m: number; onPick: (row: number) => void }) {
  const c = r.columns[m], rows = r.rows.map((x, row) => ({ name: x.cells.slice(0, (r.request.groupBy ?? []).length).join(", "), value: Number(x.cells[m] ?? 0), row })).filter(x => x.value > 0), total = rows.reduce((s, x) => s + x.value, 0) || 1;
  let from = 0;
  return (
    <div className="flex flex-wrap items-center gap-6">
      <svg viewBox="-1.05 -1.05 2.1 2.1" className="h-44 w-44 -rotate-90" role="img" aria-label={`${r.title}: ${c.label}`}>
        {rows.map((x, i) => {
          const a = from * 2 * Math.PI, b = (from += x.value / total) * 2 * Math.PI;
          return <path key={x.name} onClick={() => onPick(x.row)} className="cursor-pointer stroke-stone-900 hover:opacity-80" strokeWidth={0.03} fill={colour(i)} fillRule="evenodd"
            d={rows.length === 1 ? "M1 0A1 1 0 1 1 -1 0A1 1 0 1 1 1 0ZM.6 0A.6 .6 0 1 0 -.6 0A.6 .6 0 1 0 .6 0Z" : `M${Math.cos(a)} ${Math.sin(a)}A1 1 0 ${b - a > Math.PI ? 1 : 0} 1 ${Math.cos(b)} ${Math.sin(b)}L${0.6 * Math.cos(b)} ${0.6 * Math.sin(b)}A.6 .6 0 ${b - a > Math.PI ? 1 : 0} 0 ${0.6 * Math.cos(a)} ${0.6 * Math.sin(a)}Z`}><title>{`${x.name}: ${shown(x.value, c)}`}</title></path>;
        })}
      </svg>
      <ul className="space-y-1 text-[13px] text-stone-200">{rows.map((x, i) => <li key={x.name} className="flex items-center gap-2"><span aria-hidden className="h-2.5 w-2.5 rounded-sm" style={{ background: colour(i) }} /><span className="flex-1">{x.name}</span><b className="tabular-nums">{shown(x.value, c)}</b><span className="w-14 text-right tabular-nums text-stone-400">{((x.value / total) * 100).toFixed(1)} %</span></li>)}</ul>
    </div>
  );
}

/** The figure a card opens on: the one the report is named after, unless the chart that was asked for cannot draw it. */
export function openingFigure(r: Report, figures: Column[]): Column | undefined {
  const head = figures.find(c => c.key === datasetOf(r.request.dataset).headline);
  return head && (r.view === "table" || r.view === "kpi" || chartsFor(r, head).includes(r.view)) ? head : figures[0];
}

/** Which charts make sense for this measure: a share needs parts that add up, and different units cannot share an axis. */
export function chartsFor(r: Report, c: Column): ("bar" | "line" | "pie")[] {
  const splits = r.request.groupBy ?? [], time = splits.some(x => ["day", "week", "month"].includes(x)), mixed = r.columns.some(x => x.key === "uom");
  if (!splits.length || !r.rows.length || (mixed && (c.kind === "qty" || c.kind === "rate")) || (mixed && splits.length > 1)) return [];
  const m = r.columns.indexOf(c), whole = c.kind !== "percent" && c.kind !== "rate" && !c.label.includes(" per ") && r.moreRows === 0 && r.rows.length <= SERIES && !r.rows.some(x => Number(x.cells[m] ?? 0) < 0);
  return [...(r.rows.length > 1 && time ? ["line" as const] : []), "bar", ...(whole && splits.length === 1 && !time ? ["pie" as const] : [])];
}
