"use client";

/** Customer orders: what each customer wants dyed, and how much of it has come in. */

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { ClipboardList, ExternalLink, Loader2, MessageSquare, Plus, Share2 } from "lucide-react";
import { ShadeName } from "@/components/shade-name";
import { useJob } from "@/components/use-job";
import { Button, EmptyState, Toast } from "@/components/ui";
import {
  ListChips, ListFoot, ListHead, ListPage, ListPageHeader, ListScroll, ListToolbar, listNumCell, listRow, listTable, useListView, type ListColumn,
} from "@/components/list-view";
import { ListFilterBar, RowMenu, RowOpen, openRow } from "@/components/row-actions";
import { OrderDrawer } from "@/components/customer-orders/order-drawer";
import { CustomerWindowDrawer } from "@/components/customer-window/share-drawer";
import { MessagesDrawer } from "@/components/customer-window/messages-drawer";
import { useOrderActions } from "@/components/customer-orders/actions";
import { fmt, formatDateShort, localToday } from "@/lib/format";
import { dueState } from "@/lib/dyeing/job-card";
import { matches } from "@/lib/dyeing/batch-list";
import type { OrderTab } from "@/lib/dyeing/orders";
import type { CustomerOrder } from "@/lib/dyeing/orders-server";

type Tab = OrderTab | "all";
const STATE: Record<OrderTab, string> = { waiting: "Waiting for fabric", work: "In work", done: "Completed", cancelled: "Cancelled" };
const TABS: { key: Tab; label: string }[] = [
  { key: "waiting", label: STATE.waiting }, { key: "work", label: STATE.work }, { key: "done", label: STATE.done }, { key: "cancelled", label: STATE.cancelled }, { key: "all", label: "All orders" },
];
const DUE: Record<string, string> = { none: "text-stone-500", late: "text-rose-400", soon: "text-amber-400", ok: "text-stone-300" };
const standing = (o: CustomerOrder) => (o.tab === "waiting" && o.total.received > 0 ? "Part received" : STATE[o.tab]);
const pendingDips = (o: CustomerOrder) => o.colours.filter(c => c.steps.some(s => s.action === "labdip")).length;
/** The first date any unfinished colour is due. */
const dueOf = (o: CustomerOrder) => o.colours.filter(c => c.state !== "done" && c.state !== "none").map(c => c.expectedDate).filter(Boolean).sort()[0] ?? o.expectedDate;

export function CustomerOrders() {
  const { may } = useJob();
  const router = useRouter();
  const [orders, setOrders] = useState<CustomerOrder[] | null>(null);
  const [chosen, setTab] = useState<Tab | null>(null);
  const [q, setQ] = useState("");
  const [creating, setCreating] = useState(false);
  const [sharing, setSharing] = useState<string | null>(null);   // a customer, or "" to choose one
  const [talking, setTalking] = useState<{ partyId: string; orderId: string } | null>(null);
  const [err, setErr] = useState("");
  const [toast, setToast] = useState<{ message: string; type: string } | null>(null);

  async function load() {
    const res = await fetch("/api/customer-stock/orders").catch(() => null);
    const d = await res?.json().catch(() => null);
    if (!res?.ok || !d?.orders) { setErr(d?.error || "Could not load the orders"); return; }
    setErr(""); setOrders(d.orders);
  }
  useEffect(() => {
    load();
    if (new URLSearchParams(window.location.search).get("new") !== "1") return;
    window.history.replaceState(null, "", window.location.pathname);
    setCreating(true);
  }, []);
  const { act, drawer } = useOrderActions({ onChanged: (message, type = "success") => { if (message) setToast({ message, type }); load(); } });

  const today = localToday();
  const found = useMemo(() => (orders ?? []).filter(o => matches(q, [
    o.orderNo, o.customerRef, o.partyName, ...o.colours.map(c => c.shade), ...o.fabrics.flatMap(f => [f.itemName, f.styleNo]),
  ])), [orders, q]);
  // Until someone picks a tab: what still waits for fabric, else what is in work.
  const has = (t: OrderTab) => !!orders?.some(o => o.tab === t);
  const tab: Tab = chosen ?? (has("waiting") ? "waiting" : has("work") ? "work" : "all");
  const shown = useMemo(() => found.filter(o => tab === "all" || o.tab === tab), [found, tab]);
  const COLS = useMemo<ListColumn<CustomerOrder>[]>(() => [
    { key: "no", label: "Order", sort: r => r.orderNo, filter: { kind: "text", value: r => `${r.orderNo} ${r.customerRef ?? ""}` } },
    { key: "customer", label: "Customer", sort: r => r.partyName, filter: { kind: "multi", value: r => r.partyName } },
    { key: "colours", label: "Colours", sort: r => r.colours.length },
    { key: "ordered", label: "Ordered kg", align: "right", sort: r => r.total.ordered, descFirst: true, sum: r => r.total.ordered, sumFormat: n => fmt.weight(n) },
    { key: "received", label: "Received kg", align: "right", sort: r => r.total.received, descFirst: true, sum: r => r.total.received, sumFormat: n => fmt.weight(n) },
    { key: "due", label: "Expected Completion Date", sort: r => dueOf(r) },
    { key: "state", label: "Where it stands", sort: standing },
  ], []);
  const view = useListView(shown, COLS, { storageKey: "customer-orders", defaultSort: "due" });

  return (
    <ListPage>
      <ListPageHeader title="Customer orders" subtitle="What each customer wants dyed, colour by colour. Receive the fabric against it when it arrives.">
        {may("window") && <Button variant="secondary" icon={Share2} onClick={() => setSharing("")}>Customer window</Button>}
        {may("order") && <Button icon={Plus} onClick={() => setCreating(true)}>New order</Button>}
      </ListPageHeader>
      {!orders ? (err ? <p className="px-6 py-4 text-[13px] text-rose-400">{err}</p>
        : <div className="flex items-center gap-2 text-[13px] text-stone-500 py-10 justify-center"><Loader2 size={15} className="animate-spin" /> Loading…</div>
      ) : !orders.length ? (
        <div className="p-6"><EmptyState icon={ClipboardList} title="No customer orders yet" description="Enter the order and its colours as soon as the customer sends it. Lab dips can start before the fabric is here."
          action={may("order") ? <Button onClick={() => setCreating(true)}>New order</Button> : undefined} /></div>
      ) : (
        <>
          {err && <p className="px-6 py-2 text-[13px] text-rose-400">{err}</p>}
          <ListFilterBar label="Orders to show" tabs={TABS.map(t => ({ ...t, count: found.filter(o => t.key === "all" || o.tab === t.key).length }))}
            value={tab} onChange={setTab} q={q} onSearch={setQ} placeholder="Search order, customer, colour…" />
          <ListToolbar lv={view} noun="order" filtered={!!q.trim()} />
          <ListChips lv={view} />
          <ListScroll lv={view} empty="No orders here. Try another tab, or clear the search and filters.">
            <table className={listTable}>
              <ListHead lv={view} trailing={1} />
              <tbody>
                {view.rows.map(o => {
                  const open = () => router.push(`/supply-chain/customer-orders/${o.id}`);
                  const dips = pendingDips(o), due = dueOf(o), over = o.tab === "done" || o.tab === "cancelled";
                  return (
                    <tr key={o.id} className={`${listRow()} cursor-pointer`} onClick={e => openRow(e, open)}>
                      <td className="px-2 py-2"><RowOpen onOpen={open}>{o.orderNo}</RowOpen><div className="text-[11px] text-stone-500">{o.customerRef ?? "No customer number"}</div></td>
                      <td className="px-2 py-2 text-stone-200">{o.partyName}</td>
                      <td className="px-2 py-2 text-stone-300"><span className="inline-flex flex-wrap gap-x-3 gap-y-0.5">{o.colours.slice(0, 3).map(c => <ShadeName key={c.id} name={c.shade} colour={c.colour} depth={c.depth} />)}</span>{o.colours.length > 3 ? ` + ${o.colours.length - 3} more` : ""}</td>
                      <td className={`${listNumCell} text-stone-200`}>{fmt.weight(o.total.ordered)}</td>
                      <td className={`${listNumCell} text-stone-200`}>{fmt.weight(o.total.received)}</td>
                      <td className={`px-2 py-2 ${over ? "text-stone-500" : DUE[dueState(due, today)]}`}>{due ? formatDateShort(due) : "—"}</td>
                      <td className="px-2 py-2 text-stone-300">{standing(o)}{dips > 0 && <div className="text-[11px] text-amber-400">{dips} lab dip{dips === 1 ? "" : "s"} not approved</div>}</td>
                      <td className="px-2 py-2">
                        <div className="flex justify-end items-center gap-1.5 whitespace-nowrap">
                          {o.toCome > 0 && may("receive") && <Button size="sm" variant="secondary" title={`${fmt.weight(o.toCome)} kg still to come`} onClick={() => act({ orderId: o.id, partyId: o.partyId }, "receive")}>Receive the fabric</Button>}
                          <RowMenu label={o.orderNo} items={[{ label: "Open order", icon: ExternalLink, onClick: open }, may("window") && { label: "Messages", icon: MessageSquare, onClick: () => setTalking({ partyId: o.partyId, orderId: o.id }) }, may("window") && { label: "Customer window", icon: Share2, onClick: () => setSharing(o.partyId) }]} />
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
              {view.rows.length > 0 && <ListFoot lv={view} noun="order" trailing={1} />}
            </table>
          </ListScroll>
        </>
      )}
      {creating && <OrderDrawer onClose={() => setCreating(false)} onDone={id => { setCreating(false); router.push(`/supply-chain/customer-orders/${id}`); }} />}
      {drawer}
      {talking && <MessagesDrawer {...talking} onClose={() => setTalking(null)} />}
      {sharing !== null && <CustomerWindowDrawer partyId={sharing || undefined} onClose={() => setSharing(null)} />}
      <Toast toast={toast} onClose={() => setToast(null)} />
    </ListPage>
  );
}
