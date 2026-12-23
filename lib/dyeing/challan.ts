/**
 * Delivery challan (pure rules; docs/testing-report-challan-design.md). Grey weight against finished weight, per dye
 * lot. A part delivery takes its share of the grey by finished kg, and the last one takes the remainder.
 */

export const kg2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

/** What is stored on a delivery line when it is posted, so a reprint never changes. */
export type ChallanLine = {
  dyeLotNo: string | null; pdoNo: string | null; styleNo: string | null; exporterRef: string | null; exporterLotNo: string | null;
  gatePassNo: string | null; fabric: string; colour: string | null; colourRef: string | null; process: string | null;
  rework: boolean; rolls: number | null; grey: number | null;
};

/** The grey weight of this delivery. `total` is the grey of the whole share and `out` the finished kg it will ever give. */
export function greyPart(total: number | null, out: number, deliveredBefore: number, qty: number, greyBefore: number): number | null {
  if (total == null || !(out > 0)) return null;
  if (deliveredBefore + qty >= out - 0.005) return kg2(total - greyBefore);
  return kg2((total * (deliveredBefore + qty)) / out - greyBefore);
}

/** Grey less finished, and that as a percentage of grey. Negative when the fabric gained weight. */
export function waste(grey: number | null, finished: number): { kg: number; pct: number } | null {
  if (grey == null || !(grey > 0)) return null;
  const kg = kg2(grey - finished);
  return { kg, pct: kg2((kg / grey) * 100) };
}

export type Totals = { rolls: number; grey: number | null; finished: number };
export const totalsOf = (rows: { rolls: number | null; grey: number | null; finished: number }[]): Totals => ({
  rolls: rows.reduce((s, r) => s + (r.rolls ?? 0), 0),
  // One line without a grey weight makes the total unknown: a part total would read as a smaller wastage.
  grey: rows.some(r => r.grey == null) ? null : kg2(rows.reduce((s, r) => s + r.grey!, 0)),
  finished: kg2(rows.reduce((s, r) => s + r.finished, 0)),
});

export type SheetRow = Omit<ChallanLine, "grey" | "rolls"> & { rolls: number | null; grey: number | null; finished: number };

/** Lines grouped by dye lot. Two batches of one fabric line in a lot print as one row. */
export function groupByLot(lines: { lotId: string; qtyOut: number; challan: ChallanLine }[]): { dyeLotNo: string | null; rows: SheetRow[]; totals: Totals }[] {
  const lots = new Map<string, Map<string, SheetRow>>();
  for (const l of lines) {
    const lot = l.challan.dyeLotNo ?? "";
    const rows = lots.get(lot) ?? lots.set(lot, new Map()).get(lot)!;
    const key = `${l.lotId}|${l.challan.rework}`;
    const had = rows.get(key);
    if (!had) rows.set(key, { ...l.challan, finished: l.qtyOut });
    else {
      had.finished = kg2(had.finished + l.qtyOut);
      had.rolls = had.rolls == null && l.challan.rolls == null ? null : (had.rolls ?? 0) + (l.challan.rolls ?? 0);
      had.grey = had.grey == null || l.challan.grey == null ? null : kg2(had.grey + l.challan.grey);
    }
  }
  return [...lots].sort(([a], [b]) => a.localeCompare(b)).map(([lot, rows]) => ({ dyeLotNo: lot || null, rows: [...rows.values()], totals: totalsOf([...rows.values()]) }));
}
