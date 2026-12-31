"use client";

/** One customer order: every colour with its lab dip, how much of each fabric has come, the dye lots it became and what to do next. */

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { ArrowLeft, Ban, Loader2, MessageSquare, PackageCheck, PackagePlus, Pencil, RotateCcw, Share2 } from "lucide-react";
import { ShadeName } from "@/components/shade-name";
import { useJob } from "@/components/use-job";
import { CustomerWindowDrawer } from "@/components/customer-window/share-drawer";
import { MessagesDrawer } from "@/components/customer-window/messages-drawer";
import { Button, Toast } from "@/components/ui";
import { ListPage, ListPageHeader, listNumCell, listRow, listTable } from "@/components/list-view";
import { RowMenu } from "@/components/row-actions";
import { SelectField } from "@/components/form-kit";
import { OrderDrawer } from "@/components/customer-orders/order-drawer";
import { useOrderActions } from "@/components/customer-orders/actions";
import { askConfirm } from "@/lib/dialogs";
import { fmt, formatDateShort, localToday } from "@/lib/format";
import { dueState } from "@/lib/dyeing/job-card";
import { LAB_DIPS, LAB_DIP_LABELS } from "@/lib/dyeing/dye-lot";
import { JOB_STAGE_LABELS, type JobStage } from "@/lib/dyeing/job-flow";
import { COLOUR_STATE_LABELS, RECEIVED_ENOUGH, sumLines, type LineProgress, type OrderStatus } from "@/lib/dyeing/orders";
import type { CustomerOrder } from "@/lib/dyeing/orders-server";

type Data = CustomerOrder & { stages: { id: string; stage: JobStage; stops: string[] }[] };
const DUE: Record<string, string> = { none: "text-stone-500", late: "text-rose-400", soon: "text-amber-400", ok: "text-stone-300" };
const th = "px-2 py-2 text-left text-[12px] font-semibold text-stone-300";
const spec = (f: CustomerOrder["fabrics"][number]) => [
  f.styleNo ? `style ${f.styleNo}` : null, f.reqGsm ? `${fmt.qty(f.reqGsm)} gsm` : null, f.reqWidth ? `${fmt.qty(f.reqWidth)}" ${f.reqWidthForm ?? ""}`.trim() : null,
  ...(f.processes ?? []), ...(f.finishes ?? []),
].filter(Boolean).join(" · ");

/** Received of ordered, with a bar. More than was ordered is said, not hidden behind a full bar. */
function Kg({ p, bold }: { p: LineProgress | undefined; bold?: boolean }) {
  if (!p) return <span className="text-stone-500">—</span>;
  const over = p.received - p.ordered;
  return (
    <span className="inline-block min-w-[96px]">
      <span className={bold ? "font-semibold text-stone-100" : "text-stone-200"}>{fmt.weight(p.received)}</span><span className="text-stone-500"> of {fmt.weight(p.ordered)}</span>
      <span aria-hidden className="mt-1 block h-1 rounded-full bg-stone-800">
        <span className="block h-1 rounded-full bg-emerald-500" style={{ width: `${Math.min(100, p.ordered ? (p.received / p.ordered) * 100 : 0)}%` }} />
      </span>
      {over > p.ordered * (1 - RECEIVED_ENOUGH) && <span className="block text-[11px] text-amber-400">{fmt.weight(over)} over</span>}
    </span>
  );
}

export function CustomerOrderDetail({ id }: { id: string }) {
  const [order, setOrder] = useState<Data | null>(null);
  const [err, setErr] = useState("");
  const [editing, setEditing] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [talking, setTalking] = useState(false);
  const [toast, setToast] = useState<{ message: string; type: string } | null>(null);

  const load = useCallback(async () => {
    const res = await fetch(`/api/customer-stock/orders/${id}`).catch(() => null);
    const d = await res?.json().catch(() => null);
    if (!res?.ok) { setErr(d?.error || "Could not load this order"); return; }
    setErr(""); setOrder(d);
  }, [id]);
  useEffect(() => { load(); }, [load]);
  const { act, answerLabDip, drawer } = useOrderActions({ onChanged: (message, type = "success") => { if (message) setToast({ message, type }); load(); } });

  const { may } = useJob();
  const DUTY = { labdip: "lab", receive: "receive", lot: "plan" } as const;

  async function setStatus(status: OrderStatus, ask: string | null, done: string) {
    if (ask && !await askConfirm(ask)) return;
    const res = await fetch(`/api/customer-stock/orders/${id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ status }) }).catch(() => null);
    const d = await res?.json().catch(() => null);
    setToast(res?.ok ? { message: done, type: "success" } : { message: d?.error || "That did not work", type: "error" });
    load();
  }

  if (!order) {
    return err ? <div className="p-6 text-[13px] text-rose-400">{err}</div>
      : <div className="flex items-center gap-2 text-[13px] text-stone-500 py-10 justify-center"><Loader2 size={15} className="animate-spin" /> Loading…</div>;
  }
  const today = localToday(), live = order.status !== "Cancelled", many = order.fabrics.length > 1;
  const ref = (c: Data["colours"][number]) => ({ orderId: order.id, partyId: order.partyId, colourId: c.id, shadeId: c.shadeId, shade: c.shade });

  return (
    <ListPage>
      <ListPageHeader title={`Order ${order.orderNo}`} subtitle={[
        order.partyName, order.customerRef ? `their order ${order.customerRef}` : null, `ordered ${formatDateShort(order.orderDate)}`, order.expectedDate ? `due ${formatDateShort(order.expectedDate)}` : null,
      ].filter(Boolean).join(" · ")}>
        <Link href="/supply-chain/customer-orders" className="inline-flex items-center gap-1.5 px-2 text-[13px] text-stone-400 hover:text-stone-100"><ArrowLeft size={14} /> Customer orders</Link>
        {may("window") && <Button variant="secondary" icon={MessageSquare} onClick={() => setTalking(true)}>Messages</Button>}
        {may("window") && <Button variant="secondary" icon={Share2} onClick={() => setSharing(true)}>Customer window</Button>}
        {live && may("order") && <Button variant="secondary" icon={Pencil} onClick={() => setEditing(true)}>Change order</Button>}
        {order.toCome > 0 && may("receive") && <Button icon={PackagePlus} onClick={() => act({ orderId: order.id, partyId: order.partyId }, "receive")}>Receive the fabric</Button>}
        {may("order") && <RowMenu label={`order ${order.orderNo}`} items={[
          order.status === "Open" && order.total.received > 0 && {
            label: "No more fabric is coming", icon: PackageCheck,
            onClick: () => setStatus("Closed", order.toCome > 0 ? `${fmt.weight(order.toCome)} kg has not come. Stop expecting it? What is here carries on as normal.` : "Close this order to further fabric? What is here carries on as normal.", "Order closed: nothing more is expected"),
          },
          order.status === "Open" && order.total.received === 0 && {
            label: "Cancel order", icon: Ban, danger: true, onClick: () => setStatus("Cancelled", `Cancel order ${order.orderNo}? You can reopen it later.`, "Order cancelled"),
          },
          order.status !== "Open" && { label: "Reopen order", icon: RotateCcw, onClick: () => setStatus("Open", null, "Order reopened") },
        ]} />}
      </ListPageHeader>
      <div className="flex-1 overflow-y-auto px-6 py-4 space-y-6">
        {err && <p className="text-[13px] text-rose-400">{err}</p>}
        {!live && <p className="text-[13px] text-rose-400">This order is cancelled.</p>}
        {order.status === "Closed" && <p className="text-[13px] text-stone-400">Closed: no more fabric is expected.</p>}
        {order.note && <p className="text-[13px] text-stone-300">{order.note}</p>}

        <section>
          <h2 className="text-[15px] font-semibold text-stone-100 mb-2">Colours <span className="text-[13px] font-normal text-stone-500">· kg received of kg ordered</span></h2>
          <div className="overflow-x-auto">
            <table className={listTable}>
              <thead>
                <tr>
                  <th className={th}>Colour</th><th className={th}>Lab dip</th><th className={th}>Due</th>
                  {order.fabrics.map(f => <th key={f.id} className={`${th} text-right max-w-[200px]`}>{f.itemName}{spec(f) && <span className="block font-normal text-[11px] text-stone-500">{spec(f)}</span>}</th>)}
                  {many && <th className={`${th} text-right`}>Total</th>}
                  <th className={`${th} text-right`}>Delivered</th><th className={th}>Where it stands</th><th className={th} />
                </tr>
              </thead>
              <tbody>
                {order.colours.map(c => (
                  <tr key={c.id} className={listRow(false)}>
                    <td className="px-2 py-2 text-stone-100"><ShadeName name={c.shade} colour={c.colour} depth={c.depth} size={14} /><div className="text-[11px] text-stone-500"><span className="capitalize">{c.depth}</span>{c.colourRef ? ` · ${c.colourRef}` : ""}</div></td>
                    <td className="px-2 py-2 w-36">
                      <SelectField inset aria-label={`Lab dip of ${c.shade}`} disabled={!live || !may("lab")} value={c.labDip ?? ""} onChange={e => answerLabDip(ref(c), e.target.value || null)}>
                        <option value="">Not stated</option>
                        {LAB_DIPS.map(d => <option key={d} value={d}>{LAB_DIP_LABELS[d]}</option>)}
                      </SelectField>
                      {c.labDipApprovedOn && <span className="block mt-0.5 text-[11px] text-stone-500">{formatDateShort(c.labDipApprovedOn)}</span>}
                    </td>
                    <td className={`px-2 py-2 whitespace-nowrap ${!live || c.state === "done" || c.state === "none" ? "text-stone-500" : DUE[dueState(c.expectedDate, today)]}`}>{c.expectedDate ? formatDateShort(c.expectedDate) : "—"}</td>
                    {order.fabrics.map(f => <td key={f.id} className={listNumCell}><Kg p={c.lines.find(l => l.fabricId === f.id)} /></td>)}
                    {many && <td className={listNumCell}><Kg p={c.total} bold /></td>}
                    <td className={`${listNumCell} text-stone-300`}>{c.total.delivered > 0 ? fmt.weight(c.total.delivered) : "—"}</td>
                    <td className="px-2 py-2 text-stone-300">
                      {live ? COLOUR_STATE_LABELS[c.state] : "Cancelled"}
                      {c.dyeLots.map(d => {
                        const s = order.stages.find(x => x.id === d.id);
                        return (
                          <div key={d.id} className="text-[12px]">
                            <Link href={`/supply-chain/dye-lots/${d.id}`} className="font-mono text-sky-400 hover:underline">{d.no}</Link>
                            {s && <span className={s.stops.length ? "text-rose-400" : "text-stone-500"}> {JOB_STAGE_LABELS[s.stage]}</span>}
                          </div>
                        );
                      })}
                    </td>
                    <td className="px-2 py-2">
                      <div className="flex flex-col items-end gap-1.5 whitespace-nowrap">
                        {c.steps.filter(s => may(DUTY[s.action])).map((s, i) => <Button key={s.action} size="sm" variant={i === 0 ? "secondary" : "ghost"} title={s.detail} onClick={() => act(ref(c), s.action)}>{s.label}</Button>)}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="border-t border-stone-700">
                  <td className="px-2 py-2 font-semibold text-stone-100" colSpan={3}>{order.colours.length} colour{order.colours.length === 1 ? "" : "s"}</td>
                  {order.fabrics.map(f => <td key={f.id} className={listNumCell}><Kg bold p={sumLines(order.colours.flatMap(c => c.lines.filter(l => l.fabricId === f.id)))} /></td>)}
                  {many && <td className={listNumCell}><Kg bold p={order.total} /></td>}
                  <td className={`${listNumCell} font-semibold text-stone-100`}>{order.total.delivered > 0 ? fmt.weight(order.total.delivered) : "—"}</td><td colSpan={2} />
                </tr>
              </tfoot>
            </table>
          </div>
          <p className="mt-2 text-[12px] text-stone-500">Delivered is the grey weight of what went back, so it can be set against what came in. A fabric counts as received in full from {RECEIVED_ENOUGH * 100}% of its kg.</p>
        </section>

        <section>
          <h2 className="text-[15px] font-semibold text-stone-100 mb-2">Fabric received</h2>
          {!order.receipts.length ? <p className="text-[13px] text-stone-500">Nothing has arrived yet.</p> : (
            <ul className="divide-y divide-stone-800 rounded-lg border border-stone-800 text-[13px] max-w-2xl">
              {order.receipts.map(r => (
                <li key={r.id} className="flex items-center gap-4 px-3 py-2">
                  <span className="font-mono text-[12px] text-stone-100 w-24">{r.receiptNo}</span>
                  <span className="flex-1 text-stone-400">Gate pass {r.gatePassNo ?? "—"}</span>
                  <span className="text-stone-400">{formatDateShort(r.receivedDate)}</span>
                  <span className="w-28 text-right tabular-nums text-stone-200">{fmt.weight(r.kg)} kg</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
      {editing && <OrderDrawer order={order} onClose={() => setEditing(false)} onDone={(_, message) => { setEditing(false); setToast({ message, type: "success" }); load(); }} />}
      {talking && <MessagesDrawer partyId={order.partyId} orderId={order.id} onClose={() => setTalking(false)} />}
      {sharing && order && <CustomerWindowDrawer partyId={order.partyId} onClose={() => setSharing(false)} />}
      {drawer}
      <Toast toast={toast} onClose={() => setToast(null)} />
    </ListPage>
  );
}
