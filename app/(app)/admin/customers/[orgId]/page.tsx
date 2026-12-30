"use client";

import { useState, useEffect, useCallback } from "react";
import { useParams } from "next/navigation";
import Link from "next/link";
import {
  ChevronLeft, Loader, ExternalLink, Ban, Undo2, CheckCircle2, HandCoins,
  CreditCard, Building2, TrendingUp, FileText, Receipt, FileMinus, Blocks,
  FilePlus2, Copy,
} from "lucide-react";
import { Card, Badge, Toast, Button, Modal } from "@/components/ui";
import { Pencil } from "lucide-react";
import { EditOrgModal } from "../../_org-management";
import { fmt } from "@/lib/format";
import { MODULE_KEYS, MODULES, type ModuleKey } from "@/lib/modules";
import { askConfirm } from "@/lib/dialogs";
import { ProductChoice } from "@/components/org-product";
import { PRODUCT_LABEL, lockedBySuite, missingFromSuite, productOf, type OrgProduct } from "@/lib/org-product";

const STATUS_BADGE: Record<string, string> = {
  paid: "green", open: "blue", draft: "neutral", void: "neutral", uncollectible: "red",
  active: "green", trialing: "blue", past_due: "red", canceled: "neutral", cancelled: "neutral",
  incomplete: "yellow", unpaid: "red", issued: "green",
};
const METHOD_LABEL: Record<string, string> = {
  bank_transfer: "Bank transfer", cheque: "Cheque", cash: "Cash", card_external: "Card (external)", other: "Other", stripe: "Stripe", offline: "Offline",
};

function Stat({ label, value, icon: Icon, accent }: any) {
  return (
    <div className="p-3 rounded-xl border border-stone-800 bg-stone-900/50">
      <div className="flex items-center justify-between mb-1"><span className="text-[11px] text-stone-500">{label}</span><Icon size={13} className={accent ?? "text-stone-600"} /></div>
      <p className="text-xl font-semibold text-white tabular-nums">{value}</p>
    </div>
  );
}

type Tab = "invoices" | "payments" | "credits";

export default function CustomerDetailPage() {
  const params = useParams();
  const orgId = params?.orgId as string;
  const [data, setData]       = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [toast, setToast]     = useState<any>(null);
  const [acting, setActing]   = useState<string | null>(null);
  const [tab, setTab]         = useState<Tab>("invoices");
  const [priceOpen, setPriceOpen] = useState(false);
  const [newAmount, setNewAmount] = useState("");
  const [newInterval, setNewInterval] = useState<"month" | "year">("month");
  const [prorate, setProrate] = useState(true);
  const [savingPrice, setSavingPrice] = useState(false);
  const [savingModules, setSavingModules] = useState(false);
  const [nameOpen, setNameOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const [savingName, setSavingName] = useState(false);
  const [linkOpen, setLinkOpen] = useState(false);
  const [linkSubId, setLinkSubId] = useState("");
  const [linking, setLinking] = useState(false);
  const [creatingInvoice, setCreatingInvoice] = useState(false);
  const [editOrgOpen, setEditOrgOpen] = useState(false);
  const [subdomainOpen, setSubdomainOpen] = useState(false);
  const [subdomainInput, setSubdomainInput] = useState("");
  const [savingSubdomain, setSavingSubdomain] = useState(false);
  const [subdomainError, setSubdomainError] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await fetch(`/api/admin/billing/org/${orgId}`);
      const d = await r.json();
      if (r.ok) setData(d);
      else setToast({ type: "error", message: d.error ?? `Failed (${r.status})` });
    } catch (e: any) { setToast({ type: "error", message: e?.message ?? "Network error" }); }
    finally { setLoading(false); }
  }, [orgId]);

  useEffect(() => { if (orgId) load(); }, [orgId, load]);

  const ccy = data?.stats?.currency ?? "GBP";
  const money = (n: number) => fmt.money((n ?? 0) / 100, ccy);
  const date = (t: number | null) => t ? new Date(t).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "2-digit" }) : "—";

  // Record an offline-collected payment against a Stripe invoice (one ledger:
  // marks it paid out-of-band, no card charged, access syncs via invoice.paid).
  const [payInv, setPayInv]       = useState<any | null>(null);
  const [payMethod, setPayMethod] = useState("bank_transfer");
  const [payDate, setPayDate]     = useState("");
  const [payNote, setPayNote]     = useState("");
  const [payingOff, setPayingOff] = useState(false);

  const submitMarkPaid = async () => {
    if (!payInv) return;
    setPayingOff(true);
    try {
      const r = await fetch(`/api/admin/billing/invoices/${payInv.id}`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "mark_paid", method: payMethod, receivedDate: payDate, note: payNote.trim() || undefined }),
      });
      const d = await r.json().catch(() => ({}));
      if (r.ok) {
        // Surface the backend's provisioning outcome — a green toast on a
        // paid org with zero users is how customers end up locked out.
        if (d.warning) setToast({ type: "error", message: d.warning });
        else setToast({ type: "success", message: `Offline payment recorded${d.invited ? ` — ${d.invited} set-password invite(s) sent` : ""}` });
        setPayInv(null); load();
      }
      else setToast({ type: "error", message: d.error ?? `Failed (${r.status})` });
    } catch (e: any) {
      setToast({ type: "error", message: e?.message ?? "Network error" });
    } finally { setPayingOff(false); }
  };

  const invoiceAction = async (invId: string, body: any, confirmMsg?: string, promptNote?: boolean) => {
    if (confirmMsg && !await askConfirm(confirmMsg)) return;
    if (promptNote) { const n = window.prompt("Note / reference (optional):") ?? ""; body.note = n.trim() || undefined; }
    setActing(invId);
    try {
      const r = await fetch(`/api/admin/billing/invoices/${invId}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const d = await r.json().catch(() => ({}));
      if (r.ok) { setToast({ type: "success", message: "Done" }); load(); }
      else setToast({ type: "error", message: d.error ?? `Failed (${r.status})` });
    } catch (e: any) {
      setToast({ type: "error", message: e?.message ?? "Network error" });
    } finally { setActing(null); }
  };

  const cancelSub = async () => {
    const sub = data?.subscription; if (!sub) return;
    if (!await askConfirm(`Cancel ${data.org.name}'s subscription now and revoke access?`)) return;
    setActing("sub");
    try {
      const r = await fetch(`/api/admin/subscriptions/${sub.id}/cancel`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ atPeriodEnd: false }) });
      const d = await r.json().catch(() => ({}));
      if (r.ok) { setToast({ type: "success", message: "Subscription cancelled" }); load(); }
      else setToast({ type: "error", message: d.error ?? `Failed (${r.status})` });
    } catch (e: any) {
      setToast({ type: "error", message: e?.message ?? "Network error" });
    } finally { setActing(null); }
  };

  const toggleModule = async (key: ModuleKey, enabled: boolean) => {
    const current: ModuleKey[] = Array.isArray(data?.org?.enabledModules) ? data.org.enabledModules : [];
    const next = enabled ? [...new Set([...current, key])] : current.filter(k => k !== key);
    setSavingModules(true);
    try {
      const r = await fetch(`/api/admin/organisations/${orgId}/modules`, {
        method: "PATCH", headers: { "content-type": "application/json" },
        body: JSON.stringify({ enabledModules: next }),
      });
      const d = await r.json().catch(() => ({}));
      if (r.ok) { setToast({ type: "success", message: `${MODULES[key].label} ${enabled ? "enabled" : "disabled"}` }); load(); }
      else setToast({ type: "error", message: d.error ?? `Failed (${r.status})` });
    } catch (e: any) {
      setToast({ type: "error", message: e?.message ?? "Network error" });
    } finally { setSavingModules(false); }
  };

  const chooseProduct = async (product: OrgProduct) => {
    const question = product === "dyeing"
      ? "Set this organisation to the full Dyeing Suite? Its people will see only the Dyeing and Accounting tabs. Every module the suite needs is switched on, and Data Studio is switched off. No data is deleted."
      : "Move this organisation to Standard? Its people will see a tab for every module that is ticked. No module is switched off.";
    if (!await askConfirm(question)) return;
    setSavingModules(true);
    try {
      const r = await fetch(`/api/admin/organisations/${orgId}/modules`, {
        method: "PATCH", headers: { "content-type": "application/json" },
        body: JSON.stringify({ product }),
      });
      const d = await r.json().catch(() => ({}));
      if (r.ok) { setToast({ type: "success", message: `Product set to ${PRODUCT_LABEL[product]}` }); load(); }
      else setToast({ type: "error", message: d.error ?? `Failed (${r.status})` });
    } catch (e: any) {
      setToast({ type: "error", message: e?.message ?? "Network error" });
    } finally { setSavingModules(false); }
  };

  const openPriceModal = () => {
    const s = data?.subscription;
    setNewAmount(s?.planAmount != null ? String(s.planAmount / 100) : "");
    setNewInterval(s?.planInterval === "year" ? "year" : "month");
    setProrate(true);
    setPriceOpen(true);
  };
  const submitPrice = async () => {
    const sub = data?.subscription; if (!sub) return;
    const cents = Math.round(parseFloat(newAmount) * 100);
    if (!cents || cents <= 0) { setToast({ type: "error", message: "Enter a valid amount" }); return; }
    setSavingPrice(true);
    try {
      const r = await fetch(`/api/admin/subscriptions/${sub.id}/change-price`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ amount: cents, interval: newInterval, prorate }),
      });
      const d = await r.json().catch(() => ({}));
      if (r.ok) { setToast({ type: "success", message: "Price updated" }); setPriceOpen(false); load(); }
      else setToast({ type: "error", message: d.error ?? `Failed (${r.status})` });
    } catch (e: any) {
      setToast({ type: "error", message: e?.message ?? "Network error" });
    } finally { setSavingPrice(false); }
  };

  const openSubdomainModal = () => { setSubdomainInput(data?.org?.subdomain ?? ""); setSubdomainError(""); setSubdomainOpen(true); };
  const submitSubdomain = async () => {
    setSavingSubdomain(true); setSubdomainError("");
    try {
      const r = await fetch(`/api/admin/organisations/${orgId}/subdomain`, {
        method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ subdomain: subdomainInput.trim() || null }),
      });
      const d = await r.json().catch(() => ({}));
      if (r.ok) { setToast({ type: "success", message: d.subdomain ? `Subdomain set to ${d.subdomain}.primeaccountax.com` : "Subdomain cleared" }); setSubdomainOpen(false); load(); }
      else setSubdomainError(d.error ?? `Failed (${r.status})`);
    } catch (e: any) {
      setSubdomainError(e?.message ?? "Network error");
    } finally { setSavingSubdomain(false); }
  };

  const openNameModal = () => { setNewName(data?.org?.name ?? ""); setNameOpen(true); };
  const submitName = async () => {
    if (!newName.trim()) { setToast({ type: "error", message: "Enter a name" }); return; }
    setSavingName(true);
    try {
      const r = await fetch(`/api/admin/billing/org/${orgId}/customer`, {
        method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: newName.trim() }),
      });
      const d = await r.json().catch(() => ({}));
      if (r.ok) { setToast({ type: "success", message: "Stripe customer name updated — future invoices will use it" }); setNameOpen(false); load(); }
      else setToast({ type: "error", message: d.error ?? `Failed (${r.status})` });
    } catch (e: any) {
      setToast({ type: "error", message: e?.message ?? "Network error — the name was not updated" });
    } finally { setSavingName(false); }
  };

  // Generates a fresh invoice for the SAME subscription (no duplicate
  // subscription created) — for when the original was voided due to a stale
  // customer name/address. Update the Stripe customer name first.
  const createNewInvoice = async () => {
    const sub = data?.subscription; if (!sub) return;
    if (!await askConfirm(`Generate a new invoice for ${data.org.name}'s current subscription?`)) return;
    setCreatingInvoice(true);
    try {
      const r = await fetch(`/api/admin/subscriptions/${sub.id}/create-invoice`, { method: "POST" });
      const d = await r.json().catch(() => ({}));
      if (r.ok) { setToast({ type: "success", message: `Invoice ${d.number ?? ""} created` }); load(); }
      else setToast({ type: "error", message: d.error ?? `Failed (${r.status})` });
    } catch (e: any) {
      setToast({ type: "error", message: e?.message ?? "Network error" });
    } finally { setCreatingInvoice(false); }
  };

  const submitLinkSub = async () => {
    if (!linkSubId.trim()) { setToast({ type: "error", message: "Enter a Stripe subscription id (sub_...)" }); return; }
    setLinking(true);
    try {
      const r = await fetch(`/api/admin/billing/org/${orgId}/link-subscription`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ stripeSubscriptionId: linkSubId.trim() }),
      });
      const d = await r.json().catch(() => ({}));
      if (r.ok) { setToast({ type: "success", message: `Linked — status: ${d.status}` }); setLinkOpen(false); setLinkSubId(""); load(); }
      else setToast({ type: "error", message: d.error ?? `Failed (${r.status})` });
    } catch (e: any) {
      setToast({ type: "error", message: e?.message ?? "Network error" });
    } finally { setLinking(false); }
  };

  if (loading && !data) return <div className="p-6"><Loader size={20} className="animate-spin text-stone-500" /></div>;
  if (!data) return null;

  const { org, subscription: sub, invoices, payments, creditNotes = [], stats } = data;
  const product = productOf(org.dyehouseEdition, org.enabledModules);
  const missing = missingFromSuite(org.enabledModules);

  const tabs: { key: Tab; label: string; icon: any; count: number }[] = [
    { key: "invoices", label: "Invoices", icon: FileText, count: invoices.length },
    { key: "payments", label: "Payments", icon: Receipt, count: payments.length },
    { key: "credits",  label: "Credit Notes", icon: FileMinus, count: creditNotes.length },
  ];

  return (
    <div className="space-y-5">
      <Link href="/admin/customers" className="inline-flex items-center gap-1 text-[13px] text-stone-500 hover:text-stone-200">
        <ChevronLeft size={14} /> Customers
      </Link>

      {/* Header */}
      <div className="flex items-center gap-3">
        <div className="w-10 h-10 rounded-xl bg-stone-800 flex items-center justify-center"><Building2 size={18} className="text-stone-400" /></div>
        <div className="min-w-0">
          <h1 className="text-lg font-semibold text-white flex items-center gap-2">
            {org.name}
            <button onClick={() => setEditOrgOpen(true)} title="Rename this organisation in our app (does not touch Stripe)"
              className="text-stone-600 hover:text-stone-300 transition-colors">
              <Pencil size={13} />
            </button>
          </h1>
          <p className="text-xs text-stone-500 flex items-center gap-1.5 flex-wrap">
            {data.admins?.[0]?.email ?? sub?.billingEmail ?? "—"}
            {sub && <> · <Badge variant={(STATUS_BADGE[sub.status] ?? "neutral") as any} size="sm">{sub.isActive ? "active" : sub.status}</Badge></>}
            <span className="text-stone-700">·</span>
            <button
              onClick={() => { navigator.clipboard.writeText(org.id); setToast({ type: "success", message: "Org ID copied" }); }}
              title="Copy organisation ID (for direct DB queries)"
              className="inline-flex items-center gap-1 font-mono text-[11px] text-stone-600 hover:text-stone-300 transition-colors">
              {org.id} <Copy size={10} />
            </button>
            <span className="text-stone-700">·</span>
            <button onClick={openSubdomainModal} title="Set this org's branded subdomain (white-label)"
              className="inline-flex items-center gap-1 text-[11px] text-stone-600 hover:text-stone-300 transition-colors">
              {org.subdomain ? <span className="font-mono text-sky-400/80">{org.subdomain}.primeaccountax.com</span> : "Add subdomain"} <Pencil size={9} />
            </button>
          </p>
        </div>
        <div className="ml-auto flex items-center gap-2">
          <button
            onClick={async () => {
              const r = await fetch(`/api/admin/organisations/${orgId}/activate`, { method: "POST" });
              const d = await r.json().catch(() => ({}));
              if (!r.ok) { setToast({ type: "error", message: d.error ?? "Failed" }); return; }
              if (d.warning) setToast({ type: "error", message: d.warning });
              else setToast({ type: "success", message: `Activated — ${d.invited} set-password invite(s) sent (${d.userCount} user(s) in org)` });
              load();
            }}
            title="Activate the org and (re)send set-password invites to users without working credentials"
            className="inline-flex items-center gap-1.5 h-9 px-3.5 text-xs font-medium rounded-lg border border-emerald-800 bg-emerald-500/10 text-emerald-400 hover:bg-emerald-500/20 transition-colors">
            <CheckCircle2 size={13} /> Activate &amp; send invites
          </button>
          {data.crmLeadId && (
            <Link href={`/admin/leads/${data.crmLeadId}`}
              className="inline-flex items-center gap-1.5 h-9 px-3.5 text-xs font-medium rounded-lg border border-stone-700 text-stone-300 hover:bg-stone-800 transition-colors">
              <ExternalLink size={13} /> View in CRM
            </Link>
          )}
        </div>
      </div>

      {/* Stats */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <Stat label="MRR" value={money(stats.mrr)} icon={TrendingUp} accent="text-emerald-400" />
        <Stat label="Total billed" value={money(stats.totalBilled)} icon={CreditCard} />
        <Stat label="Total paid" value={money(stats.totalPaid)} icon={CheckCircle2} accent="text-emerald-400" />
        <Stat label="Outstanding" value={money(stats.outstanding)} icon={HandCoins} accent={stats.outstanding > 0 ? "text-amber-400" : "text-stone-600"} />
      </div>

      {/* Subscription */}
      <Card padding="md">
        <div className="flex items-center justify-between mb-3">
          <h2 className="text-sm font-semibold text-white">Subscription</h2>
          {sub && sub.source === "stripe" && (
            <div className="flex items-center gap-2">
              {sub.stripeCustomerId && (
                <button onClick={openNameModal} className="flex items-center gap-1 text-[11px] px-2 py-1 rounded border border-stone-700 text-stone-300 hover:bg-stone-700">
                  <Pencil size={11} /> Edit customer name
                </button>
              )}
              {sub.stripeSubscriptionId && sub.status !== "canceled" && sub.status !== "incomplete_expired" && (
                <button onClick={createNewInvoice} disabled={creatingInvoice} className="flex items-center gap-1 text-[11px] px-2 py-1 rounded border border-sky-700/50 text-sky-400 hover:bg-sky-500/10 disabled:opacity-40">
                  {creatingInvoice ? <Loader size={11} className="animate-spin" /> : <FilePlus2 size={11} />} Generate new invoice
                </button>
              )}
              {sub.stripeSubscriptionId && (sub.status === "canceled" || sub.status === "incomplete_expired") && (
                <Link href="/admin/customers" className="flex items-center gap-1 text-[11px] px-2 py-1 rounded border border-amber-700/50 text-amber-400 hover:bg-amber-500/10">
                  <FilePlus2 size={11} /> Subscription cancelled — start a new one
                </Link>
              )}
              <button onClick={() => { setLinkSubId(sub.stripeSubscriptionId ?? ""); setLinkOpen(true); }}
                title="Point this org's billing row at a Stripe subscription that already exists (e.g. created directly in Stripe, or after a silent webhook failure)"
                className="flex items-center gap-1 text-[11px] px-2 py-1 rounded border border-stone-700 text-stone-300 hover:bg-stone-700">
                <Pencil size={11} /> Link Stripe subscription
              </button>
              {(sub.status === "active" || sub.status === "trialing" || sub.status === "past_due") && (
                <>
                  <button onClick={openPriceModal} className="flex items-center gap-1 text-[11px] px-2 py-1 rounded border border-stone-700 text-stone-300 hover:bg-stone-700">
                    <Pencil size={11} /> Change price
                  </button>
                  <button onClick={cancelSub} disabled={acting === "sub"} className="flex items-center gap-1 text-[11px] px-2 py-1 rounded border border-rose-700/50 text-rose-400 hover:bg-rose-500/10 disabled:opacity-40">
                    {acting === "sub" ? <Loader size={11} className="animate-spin" /> : <Ban size={11} />} Cancel & revoke
                  </button>
                </>
              )}
            </div>
          )}
        </div>
        {!sub ? (
          <p className="text-sm text-stone-500">No subscription. <Link href="/admin/subscriptions" className="text-sky-400 hover:text-sky-300">Create one →</Link></p>
        ) : (
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4 text-sm">
            <div><div className="text-[11px] text-stone-500 mb-0.5">Plan</div><div className="text-stone-200">{sub.planName ?? "—"}</div></div>
            <div><div className="text-[11px] text-stone-500 mb-0.5">Price</div><div className="text-stone-200">{sub.planAmount ? `${fmt.money(sub.planAmount / 100, (sub.planCurrency ?? ccy).toUpperCase())}${sub.planInterval ? `/${sub.planInterval}` : ""}` : "—"}</div></div>
            <div><div className="text-[11px] text-stone-500 mb-0.5">Source</div><div className="text-stone-200 capitalize">{sub.source}</div></div>
            <div><div className="text-[11px] text-stone-500 mb-0.5">{sub.source === "manual" ? "Expires" : "Renews"}</div>
              <div className="text-stone-200">
                {sub.source === "manual"
                  ? (sub.manualExpiresAt ? new Date(sub.manualExpiresAt).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "No expiry")
                  : (sub.currentPeriodEnd ? new Date(sub.currentPeriodEnd).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "—")}
                {sub.cancelAtPeriodEnd && <span className="text-amber-400 text-[11px] ml-1">(cancelling)</span>}
              </div>
            </div>
            {sub.stripeSubscriptionId && (
              <div><div className="text-[11px] text-stone-500 mb-0.5">Stripe Subscription</div>
                <a href={`https://dashboard.stripe.com/subscriptions/${sub.stripeSubscriptionId}`} target="_blank" rel="noreferrer" className="text-sky-400 hover:text-sky-300 font-mono text-xs inline-flex items-center gap-1">{String(sub.stripeSubscriptionId).slice(0, 18)}… <ExternalLink size={11} /></a>
              </div>
            )}
            {sub.stripeCustomerId && (
              <div><div className="text-[11px] text-stone-500 mb-0.5">Stripe Customer</div>
                <a href={`https://dashboard.stripe.com/customers/${sub.stripeCustomerId}`} target="_blank" rel="noreferrer" className="text-sky-400 hover:text-sky-300 font-mono text-xs inline-flex items-center gap-1">{String(sub.stripeCustomerId).slice(0, 18)}… <ExternalLink size={11} /></a>
              </div>
            )}
          </div>
        )}
      </Card>

      {/* Modules */}
      <Card padding="md">
        <div className="flex items-center gap-2 mb-3">
          <Blocks size={14} className="text-stone-500" />
          <h2 className="text-sm font-semibold text-white">Product and modules</h2>
          <span className="text-[11px] text-stone-500">— what this org was sold, and which areas it can access</span>
        </div>
        <ProductChoice value={product} onChange={chooseProduct} disabled={savingModules} />
        {product === "dyeing" && missing.length > 0 && (
          <div className="mt-2.5 flex items-center gap-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-300">
            <span className="flex-1">The suite is not complete here. Missing: {missing.map(k => MODULES[k].label).join(", ")}.</span>
            <Button size="sm" variant="secondary" disabled={savingModules} onClick={() => chooseProduct("dyeing")}>Complete the suite</Button>
          </div>
        )}
        <div className="text-[11px] text-stone-500 mt-4 mb-2">
          {product === "dyeing" ? "Included in the suite, plus extras you can add" : "Modules"}
        </div>
        <div className="grid sm:grid-cols-2 gap-2.5">
          {MODULE_KEYS.map((key) => {
            const meta = MODULES[key];
            const enabled = Array.isArray(org.enabledModules) && org.enabledModules.includes(key);
            const locked = lockedBySuite(product, key, enabled);
            return (
              <label key={key} className={`flex items-start gap-2.5 rounded-lg border border-stone-800 bg-stone-900/50 p-3 ${locked ? "opacity-60" : "cursor-pointer hover:border-stone-700"}`}>
                <input type="checkbox" checked={enabled} disabled={savingModules || locked}
                  onChange={(e) => toggleModule(key, e.target.checked)}
                  className="mt-0.5 accent-emerald-500" />
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className="text-[13px] font-medium text-stone-100">{meta.label}</span>
                    {meta.core && product === "standard" && <span className="text-[9px] uppercase tracking-wide px-1.5 py-0.5 rounded-full bg-stone-800 text-stone-500">core</span>}
                    {locked && <span className="text-[11px] text-stone-500">{enabled ? "in the suite" : "not in the suite"}</span>}
                  </div>
                  <p className="text-[11px] text-stone-500 leading-snug mt-0.5">{meta.description}</p>
                </div>
              </label>
            );
          })}
        </div>
      </Card>

      {/* Tabs */}
      <div>
        <div className="flex gap-1 border-b border-stone-800 mb-0">
          {tabs.map(t => (
            <button key={t.key} onClick={() => setTab(t.key)}
              className={`flex items-center gap-1.5 px-3 py-2 text-xs font-medium border-b-2 -mb-px ${
                tab === t.key ? "border-emerald-500 text-white" : "border-transparent text-stone-500 hover:text-stone-300"
              }`}>
              <t.icon size={13} /> {t.label}
              <span className="px-1.5 py-0.5 rounded-full text-[10px] bg-stone-800 text-stone-400">{t.count}</span>
            </button>
          ))}
          {tab === "invoices" && (
            <Link href={`/admin/invoices?org=${orgId}`} className="ml-auto self-center text-[11px] text-sky-400 hover:text-sky-300">Full invoice tools →</Link>
          )}
        </div>

        <Card padding="none">
          {/* ── Invoices ── */}
          {tab === "invoices" && (
            invoices.length === 0 ? <p className="text-sm text-stone-500 py-8 text-center">No invoices yet</p> : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead><tr className="border-b border-stone-800 text-[11px] text-stone-500">
                    {["Invoice", "Billing", "Amount", "Status", "Created", "Paid", "Actions"].map(h => <th key={h} className="text-left px-4 py-2.5 font-medium">{h}</th>)}
                  </tr></thead>
                  <tbody>
                    {invoices.map((inv: any) => {
                      const canVoid = inv.status === "open" || inv.status === "draft";
                      const paidDate = inv.receivedDate ? new Date(inv.receivedDate).getTime() : inv.paidAt;
                      return (
                        <tr key={inv.id} className="border-b border-stone-800/50 hover:bg-stone-800/25">
                          <td className="px-4 py-2.5 font-mono text-xs text-stone-300">{inv.number ?? inv.id.slice(0, 12)}</td>
                          <td className="px-4 py-2.5"><span className="text-[10px] text-stone-400">{inv.billingLabel}</span></td>
                          <td className="px-4 py-2.5 tabular-nums text-stone-200">{money(inv.total)}</td>
                          <td className="px-4 py-2.5"><Badge variant={(STATUS_BADGE[inv.status] ?? "neutral") as any}>{inv.status}</Badge>{inv.refunded && <span className="text-[10px] text-rose-400 ml-1">refunded</span>}</td>
                          <td className="px-4 py-2.5 text-[11px] text-stone-400">{date(inv.created)}</td>
                          <td className="px-4 py-2.5 text-[11px]">{paidDate ? <span className="text-emerald-400/90">{date(paidDate)}</span> : <span className="text-stone-600">—</span>}</td>
                          <td className="px-4 py-2.5">
                            <div className="flex items-center gap-1.5">
                              {inv.hostedInvoiceUrl && <a href={inv.hostedInvoiceUrl} target="_blank" rel="noreferrer" className="text-stone-500 hover:text-sky-400 p-1"><ExternalLink size={13} /></a>}
                              {(inv.status === "open" || inv.status === "draft") && <button onClick={() => { setPayInv(inv); setPayMethod("bank_transfer"); setPayDate(new Date().toISOString().slice(0, 10)); setPayNote(""); }} disabled={acting === inv.id} className="text-[11px] px-2 py-1 rounded border border-emerald-700/50 text-emerald-400 hover:bg-emerald-500/10 disabled:opacity-40 flex items-center gap-1"><CheckCircle2 size={11} /> Mark paid</button>}
                              {canVoid && <button onClick={() => invoiceAction(inv.id, { action: "void" }, `Void invoice ${inv.number ?? ""}?`)} disabled={acting === inv.id} className="text-[11px] px-2 py-1 rounded border border-rose-700/50 text-rose-400 hover:bg-rose-500/10 disabled:opacity-40 flex items-center gap-1"><Ban size={11} /> Void</button>}
                              {inv.status === "paid" && !inv.refunded && <button onClick={() => invoiceAction(inv.id, { action: "refund" }, `Refund ${money(inv.total)} to ${org.name}?${inv.isSubscription ? " The subscription will be cancelled." : ""}`, true)} disabled={acting === inv.id} className="text-[11px] px-2 py-1 rounded border border-amber-700/50 text-amber-400 hover:bg-amber-500/10 disabled:opacity-40 flex items-center gap-1"><Undo2 size={11} /> Refund</button>}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )
          )}

          {/* ── Payments ── */}
          {tab === "payments" && (
            payments.length === 0 ? <p className="text-sm text-stone-500 py-8 text-center">No payments recorded yet</p> : (
              <div className="divide-y divide-stone-800/50">
                {payments.map((p: any, i: number) => (
                  <div key={i} className="flex items-center gap-3 text-sm px-4 py-3">
                    <CheckCircle2 size={14} className={p.refunded ? "text-stone-600" : "text-emerald-500"} />
                    <span className="text-stone-200 tabular-nums w-24">{money(p.amount)}</span>
                    <span className="text-[11px] text-stone-500">{METHOD_LABEL[p.method] ?? p.method}</span>
                    {p.invoiceNumber && <span className="text-[11px] text-stone-600 font-mono">{p.invoiceNumber}</span>}
                    {p.refunded && <span className="text-[11px] text-rose-400">refunded</span>}
                    <span className="text-[11px] text-stone-500 ml-auto">{date(p.date)}</span>
                  </div>
                ))}
              </div>
            )
          )}

          {/* ── Credit Notes ── */}
          {tab === "credits" && (
            creditNotes.length === 0 ? <p className="text-sm text-stone-500 py-8 text-center">No credit notes</p> : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead><tr className="border-b border-stone-800 text-[11px] text-stone-500">
                    {["Credit note", "Amount", "Reason", "Status", "Created", ""].map(h => <th key={h} className="text-left px-4 py-2.5 font-medium">{h}</th>)}
                  </tr></thead>
                  <tbody>
                    {creditNotes.map((c: any) => (
                      <tr key={c.id} className="border-b border-stone-800/50 hover:bg-stone-800/25">
                        <td className="px-4 py-2.5 font-mono text-xs text-stone-300">{c.number ?? c.id.slice(0, 12)}</td>
                        <td className="px-4 py-2.5 tabular-nums text-rose-300">−{money(c.total)}</td>
                        <td className="px-4 py-2.5 text-xs text-stone-400 capitalize">{(c.reason ?? "—").replace(/_/g, " ")}</td>
                        <td className="px-4 py-2.5"><Badge variant={(STATUS_BADGE[c.status] ?? "neutral") as any}>{c.status}</Badge></td>
                        <td className="px-4 py-2.5 text-[11px] text-stone-400">{date(c.created)}</td>
                        <td className="px-4 py-2.5 text-right">{c.pdf && <a href={c.pdf} target="_blank" rel="noreferrer" className="text-stone-500 hover:text-sky-400 inline-block p-1"><ExternalLink size={13} /></a>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
          )}
        </Card>
      </div>

      {/* Change price modal */}
      <Modal open={priceOpen} onClose={() => setPriceOpen(false)} title="Change subscription price"
        footer={<><Button variant="secondary" onClick={() => setPriceOpen(false)}>Cancel</Button>
          <Button variant="primary" onClick={submitPrice} disabled={savingPrice}>{savingPrice ? "Saving…" : "Update price"}</Button></>}>
        <div className="px-5 py-5 space-y-4">
          <p className="text-[12px] text-stone-500">The saved card is charged the new amount going forward. Proration credits/charges the difference for the current period.</p>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="text-xs text-stone-400 block mb-1.5">New amount ({ccy})</label>
              <input value={newAmount} onChange={e => setNewAmount(e.target.value)} inputMode="decimal" placeholder="499.00"
                className="w-full px-3 py-2 rounded-lg border border-stone-700 bg-stone-800/60 text-sm text-white focus:border-primary focus:outline-none" />
            </div>
            <div>
              <label className="text-xs text-stone-400 block mb-1.5">Billing cycle</label>
              <select value={newInterval} onChange={e => setNewInterval(e.target.value as any)}
                className="w-full px-3 py-2 rounded-lg border border-stone-700 bg-stone-800/60 text-sm text-white focus:border-primary focus:outline-none">
                <option value="month">Monthly</option><option value="year">Yearly</option>
              </select>
            </div>
          </div>
          <label className="flex items-center gap-2 text-xs text-stone-300 cursor-pointer">
            <input type="checkbox" checked={prorate} onChange={e => setProrate(e.target.checked)} className="accent-emerald-500" />
            Prorate the change for the current period
          </label>
        </div>
      </Modal>

      {/* Branded subdomain (white-label Phase 1) */}
      <Modal open={subdomainOpen} onClose={() => setSubdomainOpen(false)} title="Branded subdomain"
        footer={<><Button variant="secondary" onClick={() => setSubdomainOpen(false)}>Cancel</Button>
          <Button variant="primary" onClick={submitSubdomain} disabled={savingSubdomain}>{savingSubdomain ? "Saving…" : "Save"}</Button></>}>
        <div className="px-5 py-5 space-y-3">
          <p className="text-[12px] text-stone-500">Shows this org's name/logo instead of Prime Accountax on the pre-login pages (sign in, forgot password, etc) when visited at this subdomain. Lowercase letters, numbers and hyphens only. Leave blank to remove it.</p>
          <div>
            <label className="text-xs text-stone-400 block mb-1.5">Subdomain</label>
            <div className="flex items-center gap-2">
              <input value={subdomainInput} onChange={e => setSubdomainInput(e.target.value.toLowerCase())} placeholder="aberny"
                className="flex-1 px-3 py-2 rounded-lg border border-stone-700 bg-stone-800/60 text-sm text-white focus:border-primary focus:outline-none" />
              <span className="text-xs text-stone-500 whitespace-nowrap">.primeaccountax.com</span>
            </div>
          </div>
          {subdomainError && <div className="text-sm text-rose-400 bg-rose-500/10 border border-rose-500/20 rounded-lg p-2.5">{subdomainError}</div>}
        </div>
      </Modal>

      {/* Edit Stripe customer name */}
      <Modal open={nameOpen} onClose={() => setNameOpen(false)} title="Edit customer name"
        footer={<><Button variant="secondary" onClick={() => setNameOpen(false)}>Cancel</Button>
          <Button variant="primary" onClick={submitName} disabled={savingName}>{savingName ? "Saving…" : "Save"}</Button></>}>
        <div className="px-5 py-5 space-y-3">
          <p className="text-[12px] text-stone-500">Updates the name on the <span className="text-stone-300">Stripe Customer</span> record only — it does not rename this organisation in our own app (use the pencil next to the name at the top of this page for that). This only affects invoices generated <span className="text-stone-300">after</span> this change — Stripe snapshots the name onto an invoice when it's finalised, so any existing invoice keeps showing the old name. Void it and use "Generate new invoice" (or "Create Stripe invoice" if the subscription's been cancelled) to get a corrected one.</p>
          <div>
            <label className="text-xs text-stone-400 block mb-1.5">Name</label>
            <input value={newName} onChange={e => setNewName(e.target.value)} placeholder="Customer / organisation name"
              className="w-full px-3 py-2 rounded-lg border border-stone-700 bg-stone-800/60 text-sm text-white focus:border-primary focus:outline-none" />
          </div>
        </div>
      </Modal>

      {/* Link an existing Stripe subscription */}
      <Modal open={linkOpen} onClose={() => setLinkOpen(false)} title="Link Stripe subscription"
        footer={<><Button variant="secondary" onClick={() => setLinkOpen(false)}>Cancel</Button>
          <Button variant="primary" onClick={submitLinkSub} disabled={linking}>{linking ? "Linking…" : "Link"}</Button></>}>
        <div className="px-5 py-5 space-y-3">
          <p className="text-[12px] text-stone-500">
            Points this org's billing row at a subscription that <span className="text-stone-300">already exists in Stripe</span> — e.g. one created
            directly in the Stripe Dashboard, or after the invoice-first webhook step silently failed to create it (see <span className="text-stone-300">subscription_activation_failed</span> in
            the billing audit log). This never creates or charges anything — it only reads the subscription from Stripe and mirrors its real status, plan and renewal date into our own database.
          </p>
          <div>
            <label className="text-xs text-stone-400 block mb-1.5">Stripe Subscription ID</label>
            <input value={linkSubId} onChange={e => setLinkSubId(e.target.value)} placeholder="sub_... or sub_sched_..."
              className="w-full px-3 py-2 rounded-lg border border-stone-700 bg-stone-800/60 text-sm text-white font-mono focus:border-primary focus:outline-none" />
            <p className="text-[11px] text-stone-600 mt-1">A Subscription Schedule id (sub_sched_...) works too — resolved to the real subscription automatically once it has started.</p>
          </div>
        </div>
      </Modal>

      <Modal open={!!payInv} onClose={() => setPayInv(null)} title="Record offline payment"
        footer={<><Button variant="secondary" onClick={() => setPayInv(null)}>Cancel</Button>
          <Button variant="primary" onClick={submitMarkPaid} disabled={payingOff || !payDate}>{payingOff ? "Recording…" : "Mark as paid"}</Button></>}>
        <div className="px-5 py-5 space-y-4">
          <p className="text-[12px] text-stone-500">Records payment received outside Stripe (bank transfer, cheque, cash…). The Stripe invoice is marked paid <span className="text-stone-300">out-of-band</span> — no card is charged — and access syncs as normal. Stripe stays the single ledger.</p>
          {payInv && <p className="text-xs text-stone-400">Invoice <span className="font-mono text-stone-200">{payInv.number ?? payInv.id?.slice(0, 12)}</span> · <span className="text-stone-200">{money(payInv.total)}</span></p>}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="text-xs text-stone-400 block mb-1.5">Method</label>
              <select value={payMethod} onChange={e => setPayMethod(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-stone-700 bg-stone-800/60 text-sm text-white focus:border-primary focus:outline-none">
                {["bank_transfer", "cheque", "cash", "card_external", "other"].map(m => <option key={m} value={m}>{METHOD_LABEL[m] ?? m}</option>)}
              </select>
            </div>
            <div>
              <label className="text-xs text-stone-400 block mb-1.5">Received date</label>
              <input type="date" value={payDate} onChange={e => setPayDate(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-stone-700 bg-stone-800/60 text-sm text-white focus:border-primary focus:outline-none" />
            </div>
          </div>
          <div>
            <label className="text-xs text-stone-400 block mb-1.5">Reference / note (optional)</label>
            <input value={payNote} onChange={e => setPayNote(e.target.value)} placeholder="e.g. bank ref 12345 / cheque no."
              className="w-full px-3 py-2 rounded-lg border border-stone-700 bg-stone-800/60 text-sm text-white focus:border-primary focus:outline-none" />
          </div>
        </div>
      </Modal>

      {editOrgOpen && (
        <EditOrgModal org={{ id: org.id, name: org.name, slug: "", email: data.admins?.[0]?.email ?? "" }}
          onClose={() => setEditOrgOpen(false)}
          onSaved={() => { setEditOrgOpen(false); load(); }} />
      )}

      <Toast toast={toast} onClose={() => setToast(null)} />
    </div>
  );
}
