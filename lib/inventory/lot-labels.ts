/**
 * Internal lot labels and the "scan a lot" rule. Pure and client-safe (no db).
 *
 * A lot's internal number (inventory_lots.lot_no, unique org-wide) is what a goods-in label carries as a Code 128
 * barcode; scanning it must come back to exactly that lot. The supplier's own batch is NOT the barcode: it is printed
 * as text, because two suppliers may print the same batch number.
 */

import { code128BValues } from "@/lib/barcode/code128";

/** Label sizes in millimetres. 4x6 matches the shipment pallet label. */
export const LABEL_SIZES = {
  "4x2": { label: "4 × 2 in", w: 101.6, h: 50.8 },
  "3x2": { label: "3 × 2 in", w: 76.2, h: 50.8 },
  "4x6": { label: "4 × 6 in", w: 101.6, h: 152.4 },
} as const;
export type LabelSize = keyof typeof LABEL_SIZES;
export const DEFAULT_LABEL_SIZE: LabelSize = "4x2";
export const pickLabelSize = (s: unknown): LabelSize => (typeof s === "string" && s in LABEL_SIZES ? (s as LabelSize) : DEFAULT_LABEL_SIZE);

/** A scanner is a keyboard: it may add a symbology prefix (]C1), control characters, a newline. Leaves the bare code. */
export function normaliseScan(raw: string): string {
  return String(raw ?? "")
    .replace(/^\](?:C|E|A|d|Q|Z)\d/, "")
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .trim()
    .slice(0, 64);
}

/** The values to draw for a lot number, or an error string when it cannot be drawn as Code 128. */
export function lotBarcode(lotNo: string | null | undefined): { values: number[] } | { error: string } {
  const code = (lotNo ?? "").trim();
  if (!code) return { error: "This lot has no internal lot number to print." };
  try { return { values: code128BValues(code) }; }
  catch (e: any) { return { error: e?.message || "This lot number cannot be drawn as a barcode." }; }
}

export type LabelLot = {
  lotId: string; lotNo: string | null; itemName: string; qty: number; uom: string | null;
  supplierBatchNo?: string | null; sourceLotNo?: string | null; expiryDate?: string | null; receivedDate?: string | null;
  supplierName?: string | null; ownerName?: string | null;
};
export type LabelInstance = LabelLot & { copyNo: number; copies: number };

/**
 * One label per lot, repeated `copies` times; or, when `packSize` is set, one label per pack of that size (the last pack
 * carries the remainder) and each label shows its own pack quantity. Never produces more than MAX_LABELS.
 */
export const MAX_LABELS = 500;
export function expandLabels(lots: LabelLot[], opts: { copies?: number; packSize?: number | null } = {}): LabelInstance[] {
  const out: LabelInstance[] = [];
  const pack = opts.packSize && opts.packSize > 0 ? opts.packSize : null;
  const copies = Math.max(1, Math.floor(opts.copies ?? 1));
  for (const l of lots) {
    if (pack && l.qty > 0) {
      const n = Math.max(1, Math.ceil(l.qty / pack - 1e-9));
      for (let i = 0; i < n; i++) {
        const qty = i < n - 1 ? pack : Math.round((l.qty - pack * (n - 1)) * 1e6) / 1e6;
        out.push({ ...l, qty, copyNo: i + 1, copies: n });
      }
    } else {
      for (let i = 0; i < copies; i++) out.push({ ...l, copyNo: i + 1, copies });
    }
    if (out.length > MAX_LABELS) return out.slice(0, MAX_LABELS);
  }
  return out;
}
