/** Goods received and not yet in a dye lot, grouped the way a dye lot is made. Pure. */

import type { ReceivedLine } from "@/lib/dyeing/dye-lot-server";
import type { LabNeed } from "@/lib/dyeing/approval-gate";

/** Received lines that can go into one dye lot: one customer and one shade. */
export type WaitingGroup = { key: string; partyName: string; shade: string | null; colour: string | null; depth: string | null; kg: number; rolls: number; gatePasses: string[]; orders: string[]; expectedDate: string | null; lines: ReceivedLine[]; lab: WaitingForLab | null };
/** The first of these goods the lab must see before they are dyed. */
export type WaitingForLab = { need: LabNeed; lotId: string; partyId: string; shadeId: string | null; itemId: string; itemName: string; note: string | null };
const forLab = (l: ReceivedLine | undefined): WaitingForLab | null => (l?.labNeed ? { need: l.labNeed, lotId: l.lotId, partyId: l.partyId, shadeId: l.shadeId, itemId: l.itemId, itemName: l.itemName, note: l.fabricCheckNote } : null);

export function groupWaiting(lines: ReceivedLine[]): WaitingGroup[] {
  const by = new Map<string, ReceivedLine[]>();
  for (const l of lines) {
    const key = `${l.partyId}|${l.shadeId ?? l.shade ?? ""}`;
    by.set(key, [...(by.get(key) ?? []), l]);
  }
  return [...by].map(([key, ls]) => ({
    key, lines: ls, partyName: ls[0].partyName, shade: ls[0].shade, colour: ls[0].colour ?? null, depth: ls[0].depth ?? null,
    lab: forLab(ls.find(l => l.labNeed === "looks_different") ?? ls.find(l => l.labNeed)),
    kg: ls.reduce((s, l) => s + l.freeKg, 0), rolls: ls.reduce((s, l) => s + (l.freeRolls ?? 0), 0),
    gatePasses: [...new Set(ls.map(l => l.gatePassNo).filter(Boolean))] as string[],
    orders: [...new Set(ls.map(l => l.order?.customerRef ?? l.order?.no).filter(Boolean))] as string[],
    expectedDate: ls.map(l => l.expectedDate).filter(Boolean).sort()[0] ?? null,
  })).sort((a, b) => (a.expectedDate ?? "9999").localeCompare(b.expectedDate ?? "9999"));
}
