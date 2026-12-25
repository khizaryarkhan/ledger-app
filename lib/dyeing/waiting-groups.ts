/** Goods received and not yet in a dye lot, grouped the way a dye lot is made. Pure. */

import type { ReceivedLine } from "@/lib/dyeing/dye-lot-server";

/** Received lines that can go into one dye lot: one customer and one shade. */
export type WaitingGroup = { key: string; partyName: string; shade: string | null; kg: number; rolls: number; gatePasses: string[]; orders: string[]; expectedDate: string | null; lines: ReceivedLine[] };

export function groupWaiting(lines: ReceivedLine[]): WaitingGroup[] {
  const by = new Map<string, ReceivedLine[]>();
  for (const l of lines) {
    const key = `${l.partyId}|${l.shadeId ?? l.shade ?? ""}`;
    by.set(key, [...(by.get(key) ?? []), l]);
  }
  return [...by].map(([key, ls]) => ({
    key, lines: ls, partyName: ls[0].partyName, shade: ls[0].shade,
    kg: ls.reduce((s, l) => s + l.freeKg, 0), rolls: ls.reduce((s, l) => s + (l.freeRolls ?? 0), 0),
    gatePasses: [...new Set(ls.map(l => l.gatePassNo).filter(Boolean))] as string[],
    orders: [...new Set(ls.map(l => l.order?.customerRef ?? l.order?.no).filter(Boolean))] as string[],
    expectedDate: ls.map(l => l.expectedDate).filter(Boolean).sort()[0] ?? null,
  })).sort((a, b) => (a.expectedDate ?? "9999").localeCompare(b.expectedDate ?? "9999"));
}
