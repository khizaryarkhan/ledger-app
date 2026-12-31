import { fmt, formatDateShort } from "@/lib/format";
import type { Column } from "@/lib/pax/dyeing/engine";

/** A figure as a person reads it. A small one is never shown as nothing: "less than 0.01" and "0" are different facts. */
export function shown(v: string | number | null | undefined, c: Pick<Column, "kind">): string {
  if (v == null || v === "") return "–";
  if (typeof v === "string") return c.kind === "date" ? formatDateShort(v) : v;
  if (c.kind === "money") return fmt.num2(v);
  if (c.kind === "int") return String(v);
  const n = c.kind === "qty" ? fmt.qty(v) : fmt.qty(Math.round(v * 100) / 100);
  return c.kind === "percent" ? `${n} %` : n;
}
