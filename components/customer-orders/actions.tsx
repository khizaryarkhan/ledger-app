"use client";

/** Doing a colour's next step from wherever it is shown, so the order page and the Job Board cannot offer different things. */

import { useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { ReceiveDrawer } from "@/components/customer-stock/receive-drawer";
import { useDipYes } from "@/components/samples/dip-yes";
import { LotDrawer, type ShadeOption } from "@/components/dye-lots/lot-drawer";
import { askConfirm } from "@/lib/dialogs";
import { localToday } from "@/lib/format";
import type { OrderAction } from "@/lib/dyeing/orders";
import type { ReceivedLine } from "@/lib/dyeing/dye-lot-server";

/** A colour of an order, or the whole order when no colour is named. */
export type OrderRef = { orderId: string; partyId: string; colourId?: string; shadeId?: string; shade?: string };

export function useOrderActions({ onChanged }: { onChanged: (message?: string, type?: string) => void }): {
  act: (c: OrderRef, action: OrderAction) => void;
  answerLabDip: (c: OrderRef, labDip: string | null) => Promise<void>;
  drawer: ReactNode;
} {
  const router = useRouter();
  const { ask, dipDrawer } = useDipYes(onChanged);
  const [receiving, setReceiving] = useState<OrderRef | null>(null);
  const [making, setMaking] = useState<{ lines: ReceivedLine[]; free: ReceivedLine[]; shades: ShadeOption[] } | null>(null);

  /** A yes is asked against the lab dips waiting for one, so it is recorded once; anything else is simply stated. */
  async function answerLabDip(c: OrderRef, labDip: string | null) {
    if (labDip === "approved") await ask(c, () => stateLabDip(c, labDip)); else await stateLabDip(c, labDip);
  }
  async function stateLabDip(c: OrderRef, labDip: string | null) {
    const res = await fetch(`/api/customer-stock/orders/${c.orderId}`, {
      method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ colourId: c.colourId, labDip, today: localToday() }),
    }).catch(() => null);
    const d = await res?.json().catch(() => null);
    if (!res?.ok) { onChanged(d?.error || "Could not save the lab dip", "error"); return; }
    onChanged(`Lab dip saved${d.dyeLotsReleased ? `, also on ${d.dyeLotsReleased} dye lot${d.dyeLotsReleased === 1 ? "" : "s"}` : ""}`);
  }

  async function makeLot(c: OrderRef) {
    const res = await fetch("/api/customer-stock/dye-lots").catch(() => null);
    const d = await res?.json().catch(() => null);
    if (!res?.ok) { onChanged(d?.error || "Could not load the received goods", "error"); return; }
    const free = d.waiting as ReceivedLine[], lines = free.filter(l => l.order?.id === c.orderId && l.order.colourId === c.colourId);
    if (!lines.length) { onChanged("These goods have just been taken into a dye lot.", "error"); return; }
    setMaking({ lines, free, shades: d.shades });
  }

  async function act(c: OrderRef, action: OrderAction) {
    if (action === "receive") setReceiving(c);
    if (action === "lot") await makeLot(c);
    if (action === "labdip") await ask(c, async () => { if (await askConfirm(`Has the customer approved the lab dip for ${c.shade ?? "this colour"}? Dyeing can start once it is approved.`)) await stateLabDip(c, "approved"); });
  }

  const drawer = receiving
    ? <ReceiveDrawer against={receiving} onClose={() => setReceiving(null)} onDone={m => { setReceiving(null); onChanged(m); }} />
    : making
      ? <LotDrawer lines={making.lines} free={making.free} shades={making.shades} onClose={() => setMaking(null)}
          onDone={id => { setMaking(null); router.push(`/supply-chain/dye-lots/${id}`); }} />
      : dipDrawer;
  return { act, answerLabDip, drawer };
}
