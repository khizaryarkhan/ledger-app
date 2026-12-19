"use client";

import { useState, useMemo, useCallback, useEffect } from "react";
import Link from "next/link";
import { useData } from "@/components/data-provider";
import { Card } from "@/components/ui";
import {
  Mail, Search, AlertTriangle, CheckCircle,
  Info, Users, Briefcase, Check, Minus,
  FileText, Plus, Pencil, Trash2, X, ChevronDown,
} from "lucide-react";
import { fmt } from "@/lib/format";
import { Drawer, SelectField, control } from "@/components/form-kit";
import { ESCALATION_TYPE_LABELS } from "@/lib/escalation-types";

// ─────────────────────────────────────────────
// REMINDER PROGRAMME TAB
// ─────────────────────────────────────────────
function ReminderProgramme({ mailOk }: { mailOk: boolean | null }) {
  const { customers, projects, contacts, invoices, communications, orgSettings, refresh, toast } = useData();

  // Active (visible) collection stages for this org
  const rawStages: any[] = orgSettings?.stages ?? [];
  const orgStages: string[] = rawStages
    .filter((s: any) => typeof s === "string" || s.visible !== false)
    .map((s: any) => (typeof s === "string" ? s : (s.label ?? s.key ?? "")))
    .filter(Boolean);

  const [search, setSearch]       = useState("");
  const [saving, setSaving]       = useState<Record<string, boolean>>({});
  const [selected, setSelected]   = useState<Set<string>>(new Set());
  const [bulkSaving, setBulkSaving] = useState(false);
  const [statusFilter, setStatusFilter] = useState<"Active" | "Inactive" | "On Hold" | "All">("Active");
  const [viewLevel, setViewLevel] = useState<"customer" | "project">(
    orgSettings?.classificationLevel ?? "customer"
  );

  // Per-entity local email values (editable directly)
  const [emails, setEmails] = useState<Record<string, string>>({});
  const [emailDirty, setEmailDirty] = useState<Set<string>>(new Set());

  const isProjectLevel = viewLevel === "project";

  // By Customer → ALL customers (chaseByProject ones shown with violet "By Project" state)
  // By Project  → only projects whose parent customer IS flagged chaseByProject
  const entities: any[] = isProjectLevel
    ? (projects ?? []).filter((p: any) => {
        const cust = (customers ?? []).find((c: any) => c.id === p.customerId);
        return cust?.chaseByProject === true;
      })
    : (customers ?? []);

  // Initialise email inputs (only if not dirty by the user).
  //
  // Project-level fallback chain:
  //   1. Project contact already flagged receivesAuto  (already configured — keep it)
  //   2. billingEmail from the most recent invoice for that project  ← primary default
  //   3. Customer contact flagged receivesAuto
  //   4. Any project Billing contact
  //   5. Any project contact
  //   6. Any customer Billing contact
  //   7. Any customer contact
  //   8. Customer's own email field
  //
  // Customer-level fallback chain:
  //   1. Customer contact flagged receivesAuto
  //   2. billingEmail from the most recent invoice for that customer
  //   3. Any customer Billing contact
  //   4. Any customer contact
  //   5. Customer's own email field
  useEffect(() => {
    setEmails((prev) => {
      const next = { ...prev };
      entities.forEach((entity) => {
        if (emailDirty.has(entity.id)) return;

        if (isProjectLevel) {
          const projContacts = (contacts ?? []).filter((c: any) => c.projectId === entity.id);
          const custContacts = (contacts ?? []).filter((c: any) => c.customerId === entity.customerId && !c.projectId);
          const parentCust   = (customers ?? []).find((c: any) => c.id === entity.customerId);

          // Invoice billingEmail used only when NO contacts exist at all — prevents
          // the invoice email from overwriting a user-edited contact email after
          // the automation is toggled off (receivesAuto becomes false).
          const latestProjInvoiceEmail = (projContacts.length === 0 && custContacts.length === 0)
            ? (invoices ?? [])
                .filter((inv: any) => inv.projectId === entity.id && inv.billingEmail)
                .sort((a: any, b: any) => (b.invoiceDate ?? "").localeCompare(a.invoiceDate ?? ""))[0]
                ?.billingEmail ?? ""
            : "";

          next[entity.id] =
            projContacts.find((c: any) => c.receivesAuto)?.email ||
            custContacts.find((c: any) => c.receivesAuto)?.email ||
            projContacts.find((c: any) => c.type === "Billing")?.email ||
            projContacts[0]?.email ||
            custContacts.find((c: any) => c.type === "Billing")?.email ||
            custContacts[0]?.email ||
            latestProjInvoiceEmail ||
            parentCust?.email ||
            "";
        } else {
          const custContacts = (contacts ?? []).filter((c: any) => c.customerId === entity.id && !c.projectId);

          // Invoice billingEmail used only when there are NO contacts yet — prevents
          // the invoice email from overwriting a user-edited contact email after toggle off.
          const latestCustInvoiceEmail = custContacts.length === 0
            ? (invoices ?? [])
                .filter((inv: any) => inv.customerId === entity.id && !inv.projectId && inv.billingEmail)
                .sort((a: any, b: any) => (b.invoiceDate ?? "").localeCompare(a.invoiceDate ?? ""))[0]
                ?.billingEmail ?? ""
            : "";

          next[entity.id] =
            custContacts.find((c: any) => c.receivesAuto)?.email ||
            custContacts.find((c: any) => c.type === "Billing")?.email ||
            custContacts[0]?.email ||
            latestCustInvoiceEmail ||
            entity.email ||
            "";
        }
      });
      return next;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [contacts, customers, invoices, isProjectLevel]);

  // ── Derived row data ──────────────────────────
  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return entities
      .filter((e) => !q || e.name.toLowerCase().includes(q) || (e.code ?? "").toLowerCase().includes(q))
      .map((entity) => {
        const entityContacts = (contacts ?? []).filter((c: any) =>
          isProjectLevel ? c.projectId === entity.id : c.customerId === entity.id
        );
        const activeContact = entityContacts.find((c: any) => c.receivesAuto) ?? null;
        const isOn = !!activeContact && !!activeContact.email;
        const localEmail = emails[entity.id] ?? "";
        const isDirty = emailDirty.has(entity.id);

        // Count open invoices with balance > 0 for this entity (CMs excluded — negative total fails > 0)
        const openInvoices = (invoices ?? []).filter((inv: any) => {
          const matchesEntity = isProjectLevel
            ? inv.projectId === entity.id
            : inv.customerId === entity.id;
          return matchesEntity
            && inv.txnType !== "CreditMemo"
            && inv.paymentStatus !== "Paid"
            && inv.paymentStatus !== "Written Off"
            && (inv.total - (inv.paid || 0)) > 0;
        });

        // Compute outstanding and effectiveStatus (same logic as Customers / Projects pages)
        const outstanding = openInvoices.reduce(
          (sum: number, inv: any) => sum + (inv.total - (inv.paid || 0)), 0
        );
        const effectiveStatus: "Active" | "Inactive" | "On Hold" =
          entity.status === "On Hold" ? "On Hold" : outstanding > 0 ? "Active" : "Inactive";

        // Project count for customer-level rows
        const projectCount = !isProjectLevel
          ? (projects ?? []).filter((p: any) => p.customerId === entity.id).length
          : null;

        // Last outbound email sent to this entity
        const entityComms = (communications ?? []).filter((c: any) =>
          c.direction === "Outbound" &&
          c.channel   === "Email" &&
          (isProjectLevel ? c.projectId === entity.id : c.customerId === entity.id)
        );
        const lastSentAt: string | null = entityComms.length > 0
          ? entityComms.reduce((latest: any, c: any) => {
              const t = c.sentAt ?? c.createdAt ?? "";
              return t > (latest.sentAt ?? latest.createdAt ?? "") ? c : latest;
            }).sentAt ?? entityComms[entityComms.length - 1].createdAt ?? null
          : null;

        return { entity, entityContacts, activeContact, isOn, localEmail, isDirty, openInvoices, outstanding, effectiveStatus, projectCount, lastSentAt };
      })
      .filter((r) => statusFilter === "All" || r.effectiveStatus === statusFilter)
      .sort((a, b) => a.entity.name.localeCompare(b.entity.name));
  }, [entities, contacts, emails, emailDirty, search, isProjectLevel, invoices, communications, statusFilter]);

  const onCount  = rows.filter((r) => r.isOn).length;
  const offCount = rows.filter((r) => !r.isOn).length;
  const noEmailCount = rows.filter((r) => !r.localEmail).length;

  // ── Manual trigger ("Run Now") ───────────────
  const [triggerState, setTriggerState] = useState<"idle" | "running" | "done">("idle");
  const [triggerResult, setTriggerResult] = useState<any>(null);

  const handleRunNow = useCallback(async (dryRun: boolean) => {
    setTriggerState("running");
    setTriggerResult(null);
    try {
      const res = await fetch("/api/cron/trigger", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ dryRun }),
      });
      const data = await res.json();
      if (!res.ok) {
        toast(data.error ?? "Failed to trigger", "error");
        setTriggerState("idle");
        return;
      }
      setTriggerResult({ ...data, dryRun });
      setTriggerState("done");
      // Refresh orgSettings so CronStatusBanner shows the latest run stats
      if (!dryRun) refresh();
    } catch {
      toast("Request failed", "error");
      setTriggerState("idle");
    }
  }, [toast, refresh]);

  // ── API helpers ──────────────────────────────
  const patchContact = useCallback(async (contactId: string, data: any) => {
    const res = await fetch(`/api/contacts/${contactId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    });
    if (!res.ok) throw new Error("Failed to update contact");
    return res.json();
  }, []);

  const createContact = useCallback(async (entity: any, email: string) => {
    const body: any = {
      customerId: isProjectLevel ? entity.customerId : entity.id,
      name: entity.name,
      email,
      type: "Billing",
      isPrimary: false,
      receivesAuto: true,
    };
    if (isProjectLevel) body.projectId = entity.id;
    const res = await fetch("/api/contacts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error("Failed to create contact");
    return res.json();
  }, [isProjectLevel]);

  // Save the email for an entity (create or update contact)
  const validateEmails = (value: string) => {
    const parts = value.split(",").map((e) => e.trim()).filter(Boolean);
    if (parts.length === 0) return false;
    return parts.every((e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e));
  };

  const saveEmail = useCallback(
    async (entity: any, email: string, row: typeof rows[0]) => {
      if (!email.trim() || !validateEmails(email)) {
        toast("Please enter a valid email address (comma-separate multiple)", "error");
        return;
      }
      setSaving((p) => ({ ...p, [entity.id]: true }));
      try {
        if (row.activeContact) {
          await patchContact(row.activeContact.id, { email: email.trim(), receivesAuto: true });
        } else if (row.entityContacts.length > 0) {
          // Update an existing non-auto contact and enable it
          const target =
            row.entityContacts.find((c: any) => c.type === "Billing") ??
            row.entityContacts[0];
          await patchContact(target.id, { email: email.trim(), receivesAuto: true });
        } else {
          // No contact yet — create one
          await createContact(entity, email.trim());
        }
        setEmailDirty((prev) => { const s = new Set(prev); s.delete(entity.id); return s; });
        await refresh();
        toast("Email saved");
      } catch {
        toast("Failed to save email", "error");
      } finally {
        setSaving((p) => ({ ...p, [entity.id]: false }));
      }
    },
    [patchContact, createContact, refresh, toast]
  );

  // Toggle programme ON / OFF
  const handleToggle = useCallback(
    async (entity: any, row: typeof rows[0], turnOn: boolean) => {
      // If turning ON and email in input but not yet saved → save first
      const email = emails[entity.id]?.trim() ?? "";
      if (turnOn && !row.activeContact && !email) {
        toast("Enter an email address first", "error");
        return;
      }
      if (turnOn && email && !validateEmails(email)) {
        toast("One or more email addresses are invalid", "error");
        return;
      }
      setSaving((p) => ({ ...p, [entity.id]: true }));
      try {
        if (!turnOn) {
          await Promise.all(
            row.entityContacts
              .filter((c: any) => c.receivesAuto)
              .map((c: any) => patchContact(c.id, { receivesAuto: false }))
          );
        } else {
          if (row.activeContact) {
            // Already has an active contact — just re-enable it, never touch its email
            await patchContact(row.activeContact.id, { receivesAuto: true });
          } else if (row.entityContacts.length > 0) {
            // Contact exists but receivesAuto is off — re-enable it.
            // Only overwrite email if the user explicitly typed a new one (isDirty).
            // Never silently revert a previously user-edited email.
            const target =
              row.entityContacts.find((c: any) => c.type === "Billing") ?? row.entityContacts[0];
            const patch: Record<string, any> = { receivesAuto: true };
            if (row.isDirty && email) patch.email = email;
            else if (!target.email && email) patch.email = email; // fill only if blank
            await patchContact(target.id, patch);
            setEmailDirty((prev) => { const s = new Set(prev); s.delete(entity.id); return s; });
          } else if (email) {
            // No contact at all — create one with the entered email
            await createContact(entity, email);
            setEmailDirty((prev) => { const s = new Set(prev); s.delete(entity.id); return s; });
          }
        }
        await refresh();
      } catch {
        toast("Failed to update programme", "error");
      } finally {
        setSaving((p) => ({ ...p, [entity.id]: false }));
      }
    },
    [emails, patchContact, createContact, refresh, toast]
  );

  // ── Chase mode (customer-level only) ─────────
  const handleChaseMode = useCallback(
    async (entity: any, row: typeof rows[0], mode: "off" | "on" | "by-project") => {
      setSaving((p) => ({ ...p, [entity.id]: true }));
      try {
        if (mode === "by-project") {
          // Flag customer as chaseByProject, turn off any active contacts
          await fetch(`/api/customers/${entity.id}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ chaseByProject: true }),
          });
          await Promise.all(
            row.entityContacts
              .filter((c: any) => c.receivesAuto)
              .map((c: any) => patchContact(c.id, { receivesAuto: false }))
          );
          await refresh();
          toast("Switched to per-project chasing — set up reminders in the By Project tab");
        } else {
          // Switching back to customer level — clear flag first if set
          if (entity.chaseByProject) {
            await fetch(`/api/customers/${entity.id}`, {
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ chaseByProject: false }),
            });
          }
          await refresh();
          // Then handle on/off via toggle (operates on contacts)
          if (mode === "on") await handleToggle(entity, row, true);
          else await handleToggle(entity, row, false);
        }
      } catch {
        toast("Failed to update", "error");
      } finally {
        setSaving((p) => ({ ...p, [entity.id]: false }));
      }
    },
    [patchContact, refresh, toast, handleToggle]
  );

  // ── Switch a customer back to customer-level chasing ──
  const [switchingCustomer, setSwitchingCustomer] = useState<string | null>(null);
  const handleSwitchToCustomerLevel = useCallback(async (customerId: string) => {
    setSwitchingCustomer(customerId);
    try {
      await fetch(`/api/customers/${customerId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chaseByProject: false }),
      });
      await refresh();
      toast("Switched back to customer-level chasing");
    } catch {
      toast("Failed to update", "error");
    } finally {
      setSwitchingCustomer(null);
    }
  }, [refresh, toast]);

  // ── Stage change ───────────────────────────────
  const [stageChanging, setStageChanging] = useState<Record<string, boolean>>({});

  const handleStageChange = useCallback(async (entityId: string, openInvoices: any[], newStage: string) => {
    if (!newStage || openInvoices.length === 0) return;
    setStageChanging(p => ({ ...p, [entityId]: true }));
    try {
      await Promise.all(
        openInvoices.map((inv: any) =>
          fetch(`/api/invoices/${inv.id}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ collectionStage: newStage }),
          })
        )
      );
      await refresh();
    } catch {
      toast("Failed to update stage", "error");
    } finally {
      setStageChanging(p => ({ ...p, [entityId]: false }));
    }
  }, [refresh, toast]);

  // ── Batch actions ──────────────────────────────
  const allSelected  = rows.length > 0 && rows.every((r) => selected.has(r.entity.id));
  const someSelected = rows.some((r) => selected.has(r.entity.id));

  const toggleSelectAll = () => {
    if (allSelected) {
      setSelected(new Set());
    } else {
      setSelected(new Set(rows.map((r) => r.entity.id)));
    }
  };

  const handleBulk = useCallback(
    async (turnOn: boolean) => {
      const targets = rows.filter((r) => selected.has(r.entity.id));
      if (targets.length === 0) return;

      // Validate: turning ON requires an email
      if (turnOn) {
        const missing = targets.filter((r) => !r.localEmail.trim());
        if (missing.length > 0) {
          toast(`${missing.length} ${missing.length === 1 ? "row has" : "rows have"} no email — enter emails first`, "error");
          return;
        }
      }

      setBulkSaving(true);
      try {
        await Promise.all(
          targets.map(async (r) => {
            if (!turnOn) {
              return Promise.all(
                r.entityContacts
                  .filter((c: any) => c.receivesAuto)
                  .map((c: any) => patchContact(c.id, { receivesAuto: false }))
              );
            } else {
              const email = r.localEmail.trim();
              if (r.activeContact) {
                return patchContact(r.activeContact.id, { receivesAuto: true, email });
              } else if (r.entityContacts.length > 0) {
                const target =
                  r.entityContacts.find((c: any) => c.type === "Billing") ?? r.entityContacts[0];
                return patchContact(target.id, { receivesAuto: true, email });
              } else {
                return createContact(r.entity, email);
              }
            }
          })
        );
        await refresh();
        toast(`${targets.length} ${turnOn ? "turned ON" : "turned OFF"}`);
        setSelected(new Set());
      } catch {
        toast("Bulk update failed", "error");
      } finally {
        setBulkSaving(false);
      }
    },
    [rows, selected, patchContact, createContact, refresh, toast]
  );

  // ── Row renderer (shared by By Customer flat list and By Project grouped list) ──
  const renderRow = (row: typeof rows[0]) => {
    const { entity, entityContacts, activeContact, isOn, localEmail, isDirty, openInvoices, outstanding, effectiveStatus, projectCount, lastSentAt } = row;
    const isSaving      = !!saving[entity.id] || bulkSaving;
    const isStageChange = !!stageChanging[entity.id];
    const isSelected    = selected.has(entity.id);
    const emailVal      = emails[entity.id] ?? "";

    // Derive current stage(s) of open invoices for this entity
    const openInvStages = openInvoices.map((inv: any) => inv.collectionStage).filter(Boolean);
    const uniqueStages  = [...new Set<string>(openInvStages)];
    const isMixed       = uniqueStages.length > 1;
    const currentStage  = uniqueStages.length === 1 ? uniqueStages[0] : null;

    const statusBadge =
      effectiveStatus === "Active"   ? { label: "Active",   cls: "bg-emerald-500/15 text-emerald-400 ring-emerald-500/30" } :
      effectiveStatus === "On Hold"  ? { label: "On Hold",  cls: "bg-amber-500/15 text-amber-400 ring-amber-500/30"       } :
                                       { label: "Inactive", cls: "bg-stone-800 text-stone-500 ring-stone-700"              };

    const curMode: "off" | "on" | "by-project" = entity.chaseByProject ? "by-project" : isOn ? "on" : "off";
    const applyMode = (mode: "off" | "on" | "by-project") => {
      if (mode === "on" && !emailVal && !entity.chaseByProject) { toast("Enter an email address first", "error"); return; }
      handleChaseMode(entity, row, mode);
    };

    return (
      <div
        key={entity.id}
        className={`grid grid-cols-[40px_minmax(200px,1.4fr)_96px_120px_170px_minmax(220px,1.6fr)_100px_210px] gap-3 items-center px-4 py-3.5 border-b border-stone-800 last:border-0 transition-colors ${
          entity.chaseByProject ? "bg-violet-500/5" : isSelected ? "bg-stone-800/40" : ""
        } ${isSaving ? "opacity-60" : ""}`}
      >
        {/* Checkbox */}
        <div className="flex items-center justify-center">
          <button
            onClick={() => setSelected((prev) => { const s = new Set(prev); s.has(entity.id) ? s.delete(entity.id) : s.add(entity.id); return s; })}
            className={`w-4 h-4 rounded border-2 flex items-center justify-center transition-colors ${isSelected ? "bg-emerald-500 border-emerald-500" : "border-stone-600 hover:border-stone-400"}`}
          >
            {isSelected && <Check size={10} className="text-white" strokeWidth={3} />}
          </button>
        </div>

        {/* Entity name — no code/QBO ID shown */}
        <div className="min-w-0">
          <div className="text-sm font-semibold text-white truncate">{entity.name}</div>
          <div className="flex items-center gap-2 mt-0.5">
            {!isProjectLevel && projectCount !== null && (
              <span className="text-[11px] text-stone-400">
                {projectCount} project{projectCount !== 1 ? "s" : ""}
              </span>
            )}
            {openInvoices.length > 0 && (
              <span className="text-[11px] text-emerald-400">
                {!isProjectLevel ? "· " : ""}{openInvoices.length} open invoice{openInvoices.length !== 1 ? "s" : ""}
              </span>
            )}
          </div>
        </div>

        {/* Status badge */}
        <div>
          <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium ring-1 ${statusBadge.cls}`}>
            {statusBadge.label}
          </span>
        </div>

        {/* Outstanding */}
        <div className="text-right tabular-nums">
          {outstanding > 0 ? (
            <span className="text-sm font-semibold text-white">
              {fmt.money(outstanding, openInvoices[0]?.currency ?? "USD")}
            </span>
          ) : (
            <span className="text-[11px] text-stone-500">—</span>
          )}
        </div>

        {/* Stage dropdown */}
        <div>
          {openInvoices.length > 0 && orgStages.length > 0 ? (
            <SelectField
              value={currentStage ?? ""}
              disabled={isStageChange}
              onChange={e => handleStageChange(entity.id, openInvoices, e.target.value)}
              className={`!h-8 !text-xs ${isMixed ? "!border-amber-500/50 !text-amber-400" : ""}`}
            >
              {isMixed && <option value="">Mixed stages</option>}
              {!currentStage && !isMixed && <option value="">—</option>}
              {orgStages.map((s: string) => (
                <option key={s} value={s}>{s}</option>
              ))}
            </SelectField>
          ) : (
            <span className="text-[11px] text-stone-400">—</span>
          )}
        </div>

        {/* Email input */}
        <div className="flex items-center gap-2 min-w-0">
          <div className="relative flex-1 min-w-0">
            <input
              type="text"
              value={emailVal}
              disabled={isSaving}
              placeholder="billing@customer.com, cc@customer.com"
              onChange={(e) => {
                const val = e.target.value;
                setEmails((prev) => ({ ...prev, [entity.id]: val }));
                setEmailDirty((prev) => {
                  const s = new Set(prev);
                  if (val !== (activeContact?.email ?? "")) s.add(entity.id);
                  else s.delete(entity.id);
                  return s;
                });
              }}
              onKeyDown={(e) => { if (e.key === "Enter") saveEmail(entity, emailVal, row); }}
              onBlur={() => { if (isDirty && emailVal.trim()) saveEmail(entity, emailVal, row); }}
              className={`${control} !h-8 ${isDirty ? "!border-amber-500/60" : ""}`}
            />
            {isDirty && (
              <span className="absolute right-2 top-1/2 -translate-y-1/2 text-[10px] text-amber-400 font-medium pointer-events-none">unsaved</span>
            )}
          </div>
          {!emailVal ? (
            <span title="No email set"><AlertTriangle size={14} className="text-amber-400 shrink-0" /></span>
          ) : isOn ? (
            <span title="Programme active"><CheckCircle size={14} className="text-emerald-500 shrink-0" /></span>
          ) : (
            <div className="w-3.5 h-3.5 shrink-0" />
          )}
        </div>

        {/* Last sent */}
        <div className="text-[11px] leading-tight">
          {lastSentAt ? (() => {
            const d    = new Date(lastSentAt);
            const diff = Date.now() - d.getTime();
            const mins = Math.floor(diff / 60_000);
            const hrs  = Math.floor(diff / 3_600_000);
            const days = Math.floor(diff / 86_400_000);
            const label =
              mins  < 60   ? `${mins}m ago`  :
              hrs   < 24   ? `${hrs}h ago`   :
              days  < 7    ? `${days}d ago`  :
              days  < 30   ? `${Math.floor(days / 7)}w ago` :
                             d.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
            return (
              <span className="text-stone-400" title={d.toLocaleString("en-GB")}>
                {label}
              </span>
            );
          })() : (
            <span className="text-stone-500">Never</span>
          )}
        </div>

        {/* Programme control */}
        <div className="flex items-center justify-center">
          {!isProjectLevel ? (
            // By Customer: three-way switch
            <div className={`flex w-full gap-0.5 p-0.5 rounded-lg bg-stone-800 ${isSaving ? "opacity-50 pointer-events-none" : ""}`}>
              {([["off", "Off"], ["on", "On"], ["by-project", "By project"]] as const).map(([m, label]) => {
                const activeCls = m === "on" ? "bg-emerald-600 text-[#fff]" : m === "by-project" ? "bg-violet-600 text-[#fff]" : "bg-card text-white";
                return (
                  <button
                    key={m}
                    type="button"
                    onClick={() => applyMode(m)}
                    className={`h-7 rounded-md text-[12px] font-semibold transition-colors ${m === "by-project" ? "flex-[1.4]" : "flex-1"} ${curMode === m ? `${activeCls} shadow-sm` : "text-stone-400 hover:text-stone-200"}`}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          ) : (
            // By Project: ON/OFF toggle
            <div className="flex items-center gap-2">
              <button
                disabled={isSaving}
                onClick={() => handleToggle(entity, row, !isOn)}
                title={isOn ? "Click to turn off" : emailVal ? "Click to turn on" : "Enter email first"}
                className={`relative w-12 h-6 rounded-full transition-colors duration-200 focus:outline-none disabled:cursor-not-allowed ${isOn ? "bg-emerald-500" : "bg-stone-700"}`}
              >
                <span className={`absolute top-0.5 left-0.5 w-5 h-5 bg-white rounded-full shadow-sm transition-transform duration-200 ${isOn ? "translate-x-6" : "translate-x-0"}`} />
              </button>
              <span className={`text-[11px] font-semibold w-7 ${isOn ? "text-emerald-400" : "text-stone-500"}`}>
                {isOn ? "ON" : "OFF"}
              </span>
            </div>
          )}
        </div>
      </div>
    );
  };

  return (
    <div className="space-y-4">

      {/* ── No mailbox connected ── */}
      {mailOk === false && (
        <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-5 py-3.5 flex items-center gap-3 text-sm">
          <AlertTriangle size={16} className="text-amber-400 shrink-0" />
          <span className="flex-1 text-stone-300">
            <strong className="text-white">No email account connected</strong> — automated reminders can&apos;t send until you connect Gmail, Microsoft or SMTP.
          </span>
          <Link href="/settings/email" className="shrink-0 text-amber-400 font-semibold hover:underline whitespace-nowrap">
            Connect email →
          </Link>
        </div>
      )}

      {/* ── Summary + send now ── */}
      <div className="grid grid-cols-1 xl:grid-cols-[2fr_1fr] gap-4">
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          {[
            { label: "Reminders on",   value: onCount,      color: "text-emerald-400", bar: "bg-emerald-500", note: `${rows.length ? Math.round((onCount / rows.length) * 100) : 0}% of ${isProjectLevel ? "projects" : "customers"} shown` },
            { label: "Reminders off",  value: offCount,     color: "text-white",       bar: "bg-stone-500",   note: "Chased by hand" },
            { label: "Missing an email", value: noEmailCount, color: "text-amber-400", bar: "bg-amber-500",   note: noEmailCount === 0 ? "Nobody is blocked" : "Add an address to start reminders" },
          ].map(({ label, value, color, bar, note }) => (
            <div key={label} className="bg-card rounded-xl border border-stone-800 px-5 py-4 flex flex-col gap-1.5">
              <div className="text-[13px] font-medium text-stone-400">{label}</div>
              <div className={`text-[32px] leading-none font-semibold tracking-tight tabular-nums ${color}`}>{value}</div>
              <div className="h-1 rounded-full bg-stone-800 mt-1">
                <div className={`h-1 rounded-full ${bar}`} style={{ width: `${rows.length ? Math.round((value / rows.length) * 100) : 0}%` }} />
              </div>
              <div className="text-[12px] text-stone-400">{note}</div>
            </div>
          ))}
        </div>

        <div className="rounded-xl bg-primary px-5 py-5 flex flex-col gap-3 text-white">
          <div>
            <div className="text-[15px] font-semibold text-white">Send reminders now</div>
            <div className="text-[13px] leading-relaxed text-white/75 mt-1">
              Uses the template for each invoice&apos;s collection stage, sent from your connected mailbox. Preview first to see exactly what would go out. Contacts with no matching template are skipped.
            </div>
          </div>
          <div className="flex items-center gap-2 mt-auto">
            <button
              onClick={() => handleRunNow(true)}
              disabled={triggerState === "running"}
              className="h-9 px-4 text-[13px] font-semibold rounded-lg border border-white/40 text-[#fff] hover:bg-white/10 disabled:opacity-50 transition-colors"
            >
              {triggerState === "running" ? "Running…" : "Preview"}
            </button>
            <button
              onClick={() => handleRunNow(false)}
              disabled={triggerState === "running"}
              className="h-9 px-4 text-[13px] font-semibold rounded-lg bg-[#fff] text-[#1e3a8a] hover:bg-[#e8eefc] disabled:opacity-50 transition-colors"
            >
              {triggerState === "running" ? "Sending…" : "Send now"}
            </button>
            {triggerState === "done" && (
              <button onClick={() => { setTriggerState("idle"); setTriggerResult(null); }}
                aria-label="Dismiss result"
                className="h-9 px-3 text-[13px] text-white/70 hover:text-[#fff]">✕</button>
            )}
          </div>
        </div>
      </div>

      {/* ── Trigger result ── */}
      {triggerResult && (
        <div className={`rounded-xl border px-5 py-4 text-sm ${triggerResult.dryRun ? "bg-amber-500/10 border-amber-500/30" : "bg-emerald-500/10 border-emerald-500/30"}`}>
          <div className="flex items-center justify-between mb-3">
            <div className={`font-semibold ${triggerResult.dryRun ? "text-amber-200" : "text-emerald-200"}`}>
              {triggerResult.dryRun
                ? `Preview — ${triggerResult.sent ?? triggerResult.drafted} email${(triggerResult.sent ?? triggerResult.drafted) !== 1 ? "s" : ""} would be sent`
                : `✓ ${triggerResult.sent ?? triggerResult.drafted} email${(triggerResult.sent ?? triggerResult.drafted) !== 1 ? "s" : ""} sent`}
              {triggerResult.skipped > 0 && (
                <span className="ml-2 text-[11px] font-normal text-stone-400">· {triggerResult.skipped} skipped (no pending invoices)</span>
              )}
            </div>
          </div>
          {triggerResult.details?.length > 0 && (
            <table className="w-full text-[11px]">
              <thead>
                <tr className="text-stone-500 border-b border-stone-700">
                  <th className="text-left font-semibold pb-1.5 pr-3">Contact</th>
                  <th className="text-left font-semibold pb-1.5 pr-3">Entity</th>
                  <th className="text-left font-semibold pb-1.5 pr-3">Stage</th>
                  <th className="text-left font-semibold pb-1.5 pr-3">Template</th>
                  <th className="text-left font-semibold pb-1.5">Invoices</th>
                  <th className="text-left font-semibold pb-1.5 pl-3">Status</th>
                </tr>
              </thead>
              <tbody>
                {triggerResult.details.map((d: any, i: number) => (
                  <tr key={i} className="border-b border-stone-800 last:border-0">
                    <td className="py-1.5 pr-3 text-stone-300 font-mono text-[10px]">{d.contact}</td>
                    <td className="py-1.5 pr-3 text-stone-300">{d.entity}</td>
                    <td className="py-1.5 pr-3">
                      <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-stone-800 text-stone-200 border border-stone-700">{d.stage}</span>
                    </td>
                    <td className="py-1.5 pr-3 text-stone-400 text-[10px]">{d.templateName}</td>
                    <td className="py-1.5 text-stone-300">{d.invoices?.join(", ")}</td>
                    <td className="py-1.5 pl-3">
                      {d.error
                        ? <span className="text-rose-400">✗ {d.error}</span>
                        : triggerResult.dryRun
                          ? <span className="text-amber-400">would be sent</span>
                          : <span className="text-emerald-400">✓ sent</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {triggerResult.details?.length === 0 && (
            <div className="text-stone-400 text-[12px]">No pending reminders — all invoices are either not yet due, already paid, or paused.</div>
          )}
        </div>
      )}

      {/* Table card: toolbar, bulk bar, then the rows */}
      <Card padding="none" className="overflow-hidden">
        <div className="flex flex-wrap items-center gap-3 px-4 py-3.5 border-b border-stone-800">
          <div className="flex items-center gap-0.5 bg-stone-800 rounded-lg p-0.5">
            <button onClick={() => { setViewLevel("customer"); setSelected(new Set()); setStatusFilter("Active"); }}
              title="Customers chased at account level"
              className={`flex items-center gap-1.5 h-8 px-3.5 rounded-md text-[13px] font-semibold transition-colors ${viewLevel === "customer" ? "bg-card text-white shadow-sm" : "text-stone-400 hover:text-stone-200"}`}>
              <Users size={13} /> By customer
            </button>
            <button onClick={() => { setViewLevel("project"); setSelected(new Set()); setStatusFilter("Active"); }}
              title="Projects for customers flagged 'Chase by Project'"
              className={`flex items-center gap-1.5 h-8 px-3.5 rounded-md text-[13px] font-semibold transition-colors ${viewLevel === "project" ? "bg-card text-white shadow-sm" : "text-stone-400 hover:text-stone-200"}`}>
              <Briefcase size={13} /> By project
            </button>
          </div>

          <div className="w-40">
            <SelectField
              value={statusFilter}
              onChange={(e) => { setStatusFilter(e.target.value as any); setSelected(new Set()); }}
            >
              <option value="Active">Active</option>
              <option value="Inactive">Inactive</option>
              <option value="On Hold">On Hold</option>
              <option value="All">All statuses</option>
            </SelectField>
          </div>

          <div className="relative flex-1 min-w-[200px] max-w-xs">
            <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-stone-500 pointer-events-none" />
            <input value={search} onChange={(e) => setSearch(e.target.value)}
              placeholder={`Search ${isProjectLevel ? "projects" : "customers"}…`}
              className={`${control} pl-9`} />
          </div>

          <div className="ml-auto text-[13px] text-stone-400">{rows.length} {isProjectLevel ? "projects" : "customers"}</div>
        </div>

        {someSelected && (
          <div className="flex flex-wrap items-center gap-3 px-4 py-2.5 bg-primary/10 border-b border-stone-800">
            <span className="text-[13px] font-semibold text-white">{selected.size} selected</span>
            <span className="text-[13px] text-stone-400">Change reminders for all of them:</span>
            <button
              onClick={() => handleBulk(true)}
              disabled={bulkSaving}
              className="h-8 px-3.5 bg-emerald-600 hover:bg-emerald-500 text-[#fff] text-[13px] font-semibold rounded-lg transition-colors disabled:opacity-50"
            >
              Turn on
            </button>
            <button
              onClick={() => handleBulk(false)}
              disabled={bulkSaving}
              className="h-8 px-3.5 border border-stone-700 bg-card hover:bg-stone-800 text-white text-[13px] font-semibold rounded-lg transition-colors disabled:opacity-50"
            >
              Turn off
            </button>
            <button onClick={() => setSelected(new Set())}
              className="h-8 px-2.5 text-stone-400 hover:text-white text-[13px] font-medium rounded-lg transition-colors">
              Clear
            </button>
          </div>
        )}

        <div className="overflow-x-auto">
        <div className="min-w-[1120px]">
        {/* Header */}
        <div className="grid grid-cols-[40px_minmax(200px,1.4fr)_96px_120px_170px_minmax(220px,1.6fr)_100px_210px] gap-3 px-4 py-2.5 border-b border-stone-800 bg-stone-900/60">
          {/* Select all */}
          <div className="flex items-center justify-center">
            <button
              onClick={toggleSelectAll}
              className={`w-4 h-4 rounded border-2 flex items-center justify-center transition-colors ${
                allSelected
                  ? "bg-emerald-500 border-emerald-500"
                  : someSelected
                  ? "bg-stone-500 border-stone-500"
                  : "border-stone-600 hover:border-stone-400"
              }`}
            >
              {allSelected && <Check size={10} className="text-white" strokeWidth={3} />}
              {someSelected && !allSelected && <Minus size={10} className="text-white" strokeWidth={3} />}
            </button>
          </div>
          <div className="text-[12px] font-semibold text-stone-400 uppercase tracking-wider">
            {isProjectLevel ? "Project" : "Customer"}
          </div>
          <div className="text-[12px] font-semibold text-stone-400 uppercase tracking-wider">
            Status
          </div>
          <div className="text-[12px] font-semibold text-stone-400 uppercase tracking-wider text-right">
            Outstanding
          </div>
          <div className="text-[12px] font-semibold text-stone-400 uppercase tracking-wider">
            Stage
          </div>
          <div className="text-[12px] font-semibold text-stone-400 uppercase tracking-wider">
            Reminder Email
          </div>
          <div className="text-[12px] font-semibold text-stone-400 uppercase tracking-wider">
            Last Sent
          </div>
          <div className="text-[12px] font-semibold text-stone-400 uppercase tracking-wider text-center">
            Programme
          </div>
        </div>

        {rows.length === 0 && (
          <div className="py-12 text-center text-sm text-stone-500">
            {search
              ? "No results match your search"
              : isProjectLevel
              ? <span>No projects set to per-project chasing.<br /><span className="text-[11px] text-stone-400">Open a customer and enable <strong className="text-stone-500">Chase by Project</strong> to see their projects here.</span></span>
              : "No customers found"}
          </div>
        )}

        {/* By Project: group rows under their parent customer with a switch-back header */}
        {isProjectLevel && (() => {
          // Group projects by customerId
          const groups: { customerId: string; customerName: string; rows: typeof rows }[] = [];
          rows.forEach((r) => {
            const cid = r.entity.customerId ?? "unknown";
            const existing = groups.find((g) => g.customerId === cid);
            if (existing) { existing.rows.push(r); }
            else {
              const cust = (customers ?? []).find((c: any) => c.id === cid);
              groups.push({ customerId: cid, customerName: cust?.name ?? cid, rows: [r] });
            }
          });
          return groups.map(({ customerId, customerName, rows: groupRows }) => (
            <div key={customerId}>
              {/* Customer group header */}
              <div className="flex items-center gap-2 px-4 py-2 bg-violet-500/10 border-b border-violet-500/20">
                <Users size={12} className="text-violet-400 shrink-0" />
                <span className="text-[12px] font-semibold text-violet-300">{customerName}</span>
                <span className="text-[11px] text-violet-500">{groupRows.length} project{groupRows.length !== 1 ? "s" : ""}</span>
              </div>
              {groupRows.map((row) => renderRow(row))}
            </div>
          ));
        })()}

        {/* By Customer: flat list */}
        {!isProjectLevel && rows.map((row) => renderRow(row))}
        </div>
        </div>
      </Card>

      {/* Footer note */}
      <div className="flex items-start gap-2 px-1 text-[12px] text-stone-500">
        <Info size={13} className="mt-0.5 shrink-0" />
        <span>
          Emails are sent only for <strong className="text-stone-300">open invoices with an outstanding balance</strong>.
          Invoices in Disputed or Promise to Pay stages are always skipped.
          Email subjects include the project/customer reference and invoice numbers.
          Type directly in the email field — it saves automatically on Enter or when you click away.
          <strong className="text-stone-300"> Multiple recipients supported</strong> — just separate addresses with a comma.
        </span>
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────
// EMAIL TEMPLATES TAB
// ─────────────────────────────────────────────

type EmailTemplate = {
  id: string;
  name: string;
  subject: string;
  body: string;
  collectionStage: string | null;
  // Optional narrower match on top of collectionStage — lets "Escalated"
  // carry different wording per escalation type (Legal, Retention, ...)
  // instead of every type sharing one generic template.
  escalationType: string | null;
  isActive: boolean;
  isDefault: boolean;
  sendIntervalDays: number;
};

const ESCALATED_STAGE = "Escalated";

const FREQUENCY_OPTIONS = [
  { label: "Every week",       days: 7   },
  { label: "Every 2 weeks",    days: 14  },
  { label: "Every month",      days: 30  },
  { label: "Every 3 months",   days: 90  },
  { label: "Custom",           days: 0   }, // 0 = custom input
];

const BLANK_TEMPLATE: Omit<EmailTemplate, "id" | "isActive"> = {
  name: "",
  subject: "",
  body: "",
  collectionStage: null,
  escalationType: null,
  isDefault: false,
  sendIntervalDays: 7,
};

const PLACEHOLDER_HELP = [
  { key: "{name}",         desc: "Contact's first name (e.g. John)" },
  { key: "{invoiceLines}", desc: "Bullet list of invoice number, balance & overdue status" },
  { key: "{ref}",          desc: "Customer / project code (e.g. ACME-001)" },
];


function EmailTemplates() {
  const { orgSettings, toast } = useData();

  // All org collection stages (customisable) — fall back to common defaults.
  // stages may be stored as plain strings OR as objects {key, label, color, visible, ...}
  // Only show stages that are visible (active) — hidden stages are excluded.
  const rawStages: any[] = orgSettings?.stages ?? [
    "New", "Open", "1st Reminder Sent", "2nd Reminder Sent", "Final Demand Sent",
    "Disputed", "On Hold", "Promise to Pay", "Escalated", "Legal",
  ];
  const orgStages: string[] = rawStages
    .filter((s) => typeof s === "string" || s.visible !== false)
    .map((s) => (typeof s === "string" ? s : (s.label ?? s.key ?? "")))
    .filter(Boolean);

  const [templates, setTemplates]   = useState<EmailTemplate[]>([]);
  const [loading, setLoading]       = useState(true);
  const [editing, setEditing]       = useState<EmailTemplate | null>(null);  // null = closed
  const [isNew, setIsNew]           = useState(false);
  const [saving, setSaving]         = useState(false);
  const [deleting, setDeleting]     = useState<string | null>(null);

  // ── Load ──────────────────────────────────
  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/email-templates");
      if (res.ok) setTemplates(await res.json());
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  // ── Helpers ───────────────────────────────
  const openNew = () => {
    setEditing({ id: "", ...BLANK_TEMPLATE, isActive: true });
    setIsNew(true);
  };

  const openEdit = (t: EmailTemplate) => {
    setEditing({ ...t });
    setIsNew(false);
  };

  const closeEditor = () => { setEditing(null); setIsNew(false); };

  const handleSave = async () => {
    if (!editing) return;
    if (!editing.name.trim())    { toast("Template name is required", "error"); return; }
    if (!editing.subject.trim()) { toast("Subject is required", "error"); return; }
    if (!editing.body.trim())    { toast("Body is required", "error"); return; }

    setSaving(true);
    try {
      const payload = {
        name:             editing.name.trim(),
        subject:          editing.subject.trim(),
        body:             editing.body.trim(),
        collectionStage:  editing.collectionStage || null,
        escalationType:   editing.collectionStage === ESCALATED_STAGE ? (editing.escalationType || null) : null,
        isActive:         editing.isActive,
        sendIntervalDays: editing.sendIntervalDays ?? 7,
      };

      if (isNew) {
        const res = await fetch("/api/email-templates", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        if (!res.ok) throw new Error("Failed to create template");
        toast("Template created");
      } else {
        const res = await fetch(`/api/email-templates/${editing.id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        if (!res.ok) throw new Error("Failed to save template");
        toast("Template saved");
      }

      await load();
      closeEditor();
    } catch (e: any) {
      toast(e.message ?? "Failed to save", "error");
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (id: string) => {
    setDeleting(id);
    try {
      await fetch(`/api/email-templates/${id}`, { method: "DELETE" });
      toast("Template deleted");
      await load();
    } catch {
      toast("Failed to delete", "error");
    } finally {
      setDeleting(null);
    }
  };

  const handleSetDefault = async (id: string) => {
    try {
      await fetch(`/api/email-templates/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isDefault: true }),
      });
      toast("Default template updated");
      await load();
    } catch {
      toast("Failed to update default", "error");
    }
  };

  // Stages already assigned to a template (for warning duplicate assignment).
  // Keyed on stage + escalation type together — "Escalated" can hold one
  // template per escalation type plus one generic (null) fallback, so it
  // isn't blocked as "already assigned" the moment ANY Escalated template
  // exists. Every other stage still allows exactly one, as before.
  const otherTemplates = templates.filter((t) => t.id !== (editing?.id ?? ""));
  const assignedStages = new Set(
    otherTemplates.filter((t) => t.collectionStage && t.collectionStage !== ESCALATED_STAGE).map((t) => t.collectionStage!)
  );
  const assignedEscalationTypes = new Set(
    otherTemplates.filter((t) => t.collectionStage === ESCALATED_STAGE && t.escalationType).map((t) => t.escalationType!)
  );
  // Whether the GENERIC (no escalation type) Escalated template is already taken.
  const genericEscalatedTaken = otherTemplates.some((t) => t.collectionStage === ESCALATED_STAGE && !t.escalationType);

  // ── Render ────────────────────────────────
  return (
    <div className="space-y-4">

      <div className="flex flex-wrap items-start gap-5">

        {/* Template list */}
        <div className="flex-1 basis-[640px] min-w-0 space-y-3">
          <div className="flex items-center justify-between">
            <div className="text-[15px] font-semibold text-white">
              {templates.length === 0 ? "No templates yet" : `${templates.length} template${templates.length !== 1 ? "s" : ""}`}
            </div>
            <button
              onClick={openNew}
              className="flex items-center gap-1.5 h-9 px-4 text-[13px] font-semibold rounded-lg bg-primary hover:bg-primary-hover text-white transition-colors"
            >
              <Plus size={14} /> New template
            </button>
          </div>

          {loading && <div className="text-sm text-stone-400 py-8 text-center">Loading…</div>}

          {!loading && templates.length === 0 && (
            <Card>
              <div className="py-8 text-center">
                <Mail size={28} className="mx-auto text-stone-500 mb-3" />
                <div className="text-sm font-medium text-white mb-1">No email templates yet</div>
                <div className="text-[13px] text-stone-400 mb-4 max-w-xs mx-auto">
                  Create a template for each collection stage you use — e.g. &ldquo;1st Reminder Sent&rdquo;, &ldquo;Final Demand Sent&rdquo;.
                </div>
                <button onClick={openNew} className="flex items-center gap-1.5 h-9 px-4 text-[13px] font-semibold rounded-lg bg-primary hover:bg-primary-hover text-white transition-colors mx-auto">
                  <Plus size={14} /> Create first template
                </button>
              </div>
            </Card>
          )}

          {!loading && templates.length > 0 && (
            <Card padding="none" className="overflow-hidden divide-y divide-stone-800">
              {templates.map((t) => (
                <div key={t.id} className="flex flex-wrap items-start gap-4 px-5 py-4">
                  <div className="w-44 shrink-0">
                    {t.collectionStage ? (
                      <span className="inline-flex items-center min-h-[26px] px-2.5 py-0.5 rounded-md text-[12px] font-semibold bg-emerald-500/15 text-emerald-400 border border-emerald-500/30">
                        {t.collectionStage}{t.escalationType ? ` · ${t.escalationType}` : ""}
                      </span>
                    ) : (
                      <span className="inline-flex items-center min-h-[26px] px-2.5 py-0.5 rounded-md text-[12px] font-semibold bg-stone-800 text-stone-400 border border-stone-700">
                        Unassigned
                      </span>
                    )}
                  </div>

                  <div className="flex-1 min-w-[220px]">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-sm font-semibold text-white">{t.name}</span>
                      {t.isDefault && (
                        <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-primary/15 text-primary-ink">Default</span>
                      )}
                      {!t.isActive && (
                        <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-stone-800 text-stone-400 border border-stone-700">Inactive</span>
                      )}
                    </div>
                    <div className="text-[13px] text-stone-300 mt-0.5 truncate">
                      <span className="text-stone-500">Subject</span> · {t.subject}
                    </div>
                    <div className="text-[13px] text-stone-400 mt-1 line-clamp-2 whitespace-pre-wrap leading-relaxed">
                      {t.body.slice(0, 180)}{t.body.length > 180 ? "…" : ""}
                    </div>
                  </div>

                  <div className="flex flex-col items-end gap-2 shrink-0">
                    {t.sendIntervalDays && (
                      <span className="text-[12px] font-semibold px-2.5 py-1 rounded-md bg-stone-800 text-stone-300">
                        {FREQUENCY_OPTIONS.find(o => o.days === t.sendIntervalDays)?.label ?? `Every ${t.sendIntervalDays} days`}
                      </span>
                    )}
                    <div className="flex items-center gap-1">
                      {!t.isDefault && (
                        <button
                          onClick={() => handleSetDefault(t.id)}
                          className="h-8 px-2.5 text-[12px] font-medium rounded-md text-stone-400 hover:bg-stone-800 hover:text-white transition-colors"
                          title="Use as default email when sending invoices"
                        >
                          Set default
                        </button>
                      )}
                      <button
                        onClick={() => openEdit(t)}
                        className="h-8 w-8 flex items-center justify-center rounded-md hover:bg-stone-800 text-stone-400 hover:text-white transition-colors"
                        title="Edit template"
                        aria-label="Edit template"
                      >
                        <Pencil size={14} />
                      </button>
                      <button
                        onClick={() => handleDelete(t.id)}
                        disabled={deleting === t.id}
                        className="h-8 w-8 flex items-center justify-center rounded-md hover:bg-rose-500/15 text-stone-400 hover:text-rose-400 transition-colors disabled:opacity-40"
                        title="Delete template"
                        aria-label="Delete template"
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </Card>
          )}
        </div>

        {/* Side rail: coverage, how it works, placeholders */}
        <aside className="w-full lg:w-[340px] shrink-0 space-y-4">
          <Card>
            <div className="text-sm font-semibold text-white">Stage coverage</div>
            <p className="text-[13px] leading-relaxed text-stone-400 mt-1 mb-3">An invoice is only chased if its stage has an active template.</p>
            {orgStages.map((stage) => {
              const covered = templates.some((t) => t.isActive && t.collectionStage === stage);
              const paused = ["Disputed", "On Hold", "Promised", "Promise to Pay"].includes(stage);
              return (
                <div key={stage} className="flex items-center justify-between gap-3 py-2 border-t border-stone-800 text-[13px]">
                  <span className="text-white">{stage}</span>
                  <span className={`font-semibold text-right ${covered ? "text-emerald-400" : paused ? "text-stone-500" : "text-amber-400"}`}>
                    {covered ? "Template set" : paused ? "Never chased" : "No template — skipped"}
                  </span>
                </div>
              );
            })}
          </Card>

          <Card>
            <div className="flex items-start gap-3">
              <Info size={16} className="text-stone-400 mt-0.5 shrink-0" />
              <div className="text-[13px] leading-relaxed text-stone-400">
                <div className="font-semibold text-white mb-1">You control every word</div>
                Write your own email for each collection stage. When an email is sent, the invoice&apos;s current{" "}
                <strong className="text-stone-200">collection stage</strong> picks the matching template. No wording is ever chosen from age numbers.
              </div>
            </div>
          </Card>

          <Card>
            <div className="text-sm font-semibold text-white mb-3 flex items-center gap-2">
              <FileText size={14} className="text-stone-400" /> Fill-in fields
            </div>
            <div className="space-y-2.5">
              {PLACEHOLDER_HELP.map(({ key, desc }) => (
                <div key={key} className="flex items-baseline gap-3">
                  <code className="text-[12px] font-mono bg-stone-800 px-2 py-0.5 rounded text-emerald-400 shrink-0">{key}</code>
                  <span className="text-[13px] text-stone-400">{desc}</span>
                </div>
              ))}
            </div>
            <p className="text-[12px] text-stone-500 mt-3">
              The invoice reference and entity code are appended to the subject automatically.
            </p>
          </Card>
        </aside>
      </div>

      {/* ── Editor modal ── */}
      {editing && (
        <Drawer
          size="xl"
          title={isNew ? "New email template" : "Edit template"}
          onClose={closeEditor}
          // A template is a long form — name, stage, subject, a body editor and
          // the schedule block. In the old box the whole thing scrolled, Save
          // included.
          footer={
            <div className="flex items-center justify-end gap-2">
              <button onClick={closeEditor} className="h-9 px-4 text-sm rounded-lg border border-stone-700 text-stone-400 hover:bg-stone-800 transition-colors">
                Cancel
              </button>
              <button
                onClick={handleSave}
                disabled={saving}
                className="h-9 px-5 text-sm font-semibold rounded-lg bg-emerald-500 hover:bg-emerald-400 text-white disabled:opacity-50 transition-colors"
              >
                {saving ? "Saving…" : isNew ? "Create template" : "Save changes"}
              </button>
            </div>
          }
        >
            <div className="space-y-4">
              {/* Template name */}
              <div>
                <label className="block text-[12px] font-semibold text-stone-400 mb-1">Template name</label>
                <input
                  type="text"
                  value={editing.name}
                  onChange={(e) => setEditing((p) => p && ({ ...p, name: e.target.value }))}
                  placeholder="e.g. Friendly Reminder, Final Demand"
                  className="w-full h-9 px-3 text-sm rounded-lg border border-stone-700 focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none bg-stone-800/60 text-white placeholder-stone-500"
                />
              </div>

              {/* Collection stage */}
              <div>
                <label className="block text-[12px] font-semibold text-stone-400 mb-1">Collection stage</label>
                <p className="text-[11px] text-stone-500 mb-1.5">
                  Choose the invoice stage that triggers this template. One template per stage —
                  except Escalated, which can also hold one template per escalation type.
                </p>
                <select
                  value={editing.collectionStage ?? ""}
                  onChange={(e) => setEditing((p) => p && ({ ...p, collectionStage: e.target.value || null }))}
                  className="w-full h-9 px-3 text-sm rounded-lg border border-stone-700 focus:border-primary focus:outline-none bg-stone-800 text-white"
                >
                  <option value="">— Not assigned —</option>
                  {orgStages.map((s) => (
                    <option key={s} value={s} disabled={assignedStages.has(s)}>
                      {s}{assignedStages.has(s) ? " (already assigned)" : ""}
                    </option>
                  ))}
                </select>
              </div>

              {/* Escalation type — only meaningful for the Escalated stage.
                  Optional: leaving it unset keeps this template as the
                  generic fallback every escalation type used to share. */}
              {editing.collectionStage === ESCALATED_STAGE && (
                <div>
                  <label className="block text-[12px] font-semibold text-stone-400 mb-1">Escalation type (optional)</label>
                  <p className="text-[11px] text-stone-500 mb-1.5">
                    Narrow this template to one escalation type (e.g. Legal, Retention) instead of
                    every escalated invoice getting the same generic wording. Leave unset for the
                    fallback used by any type without its own template.
                  </p>
                  <select
                    value={editing.escalationType ?? ""}
                    onChange={(e) => setEditing((p) => p && ({ ...p, escalationType: e.target.value || null }))}
                    className="w-full h-9 px-3 text-sm rounded-lg border border-stone-700 focus:border-primary focus:outline-none bg-stone-800 text-white"
                  >
                    <option value="" disabled={genericEscalatedTaken}>
                      — Any (generic fallback) —{genericEscalatedTaken ? " (already assigned)" : ""}
                    </option>
                    {ESCALATION_TYPE_LABELS.map((label) => (
                      <option key={label} value={label} disabled={assignedEscalationTypes.has(label)}>
                        {label}{assignedEscalationTypes.has(label) ? " (already assigned)" : ""}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {/* Subject */}
              <div>
                <label className="block text-[12px] font-semibold text-stone-400 mb-1">Email subject</label>
                <p className="text-[11px] text-stone-500 mb-1.5">Supports <code className="font-mono bg-stone-800 px-1 rounded text-emerald-400">{"{ref}"}</code> placeholder. Invoice numbers are appended automatically.</p>
                <input
                  type="text"
                  value={editing.subject}
                  onChange={(e) => setEditing((p) => p && ({ ...p, subject: e.target.value }))}
                  placeholder="e.g. Payment Reminder | {ref}"
                  className="w-full h-9 px-3 text-sm rounded-lg border border-stone-700 focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none bg-stone-800/60 text-white placeholder-stone-500"
                />
              </div>

              {/* Body */}
              <div>
                <label className="block text-[12px] font-semibold text-stone-400 mb-1">Email body</label>
                <p className="text-[11px] text-stone-500 mb-1.5">
                  Use <code className="font-mono bg-stone-800 px-1 rounded text-emerald-400">{"{name}"}</code> for the contact&apos;s first name,{" "}
                  <code className="font-mono bg-stone-800 px-1 rounded text-emerald-400">{"{invoiceLines}"}</code> for the invoice list,{" "}
                  <code className="font-mono bg-stone-800 px-1 rounded text-emerald-400">{"{ref}"}</code> for the entity code.
                </p>
                <textarea
                  value={editing.body}
                  onChange={(e) => setEditing((p) => p && ({ ...p, body: e.target.value }))}
                  rows={10}
                  placeholder={`Hi {name},\n\nI hope you are well. Please find the following invoices outstanding on your account:\n\n{invoiceLines}\n\nPlease don't hesitate to get in touch if you have any queries.\n\nMany thanks`}
                  className="w-full px-3 py-2.5 text-sm rounded-lg border border-stone-700 focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none bg-stone-800/60 text-white placeholder-stone-500 resize-none font-mono leading-relaxed"
                />
              </div>

              {/* Active toggle */}
              <div className="flex items-center gap-3">
                <button
                  onClick={() => setEditing((p) => p && ({ ...p, isActive: !p.isActive }))}
                  className={`relative w-10 h-5 rounded-full transition-colors duration-200 ${editing.isActive ? "bg-emerald-500" : "bg-stone-700"}`}
                >
                  <span className={`absolute top-0.5 left-0.5 w-4 h-4 bg-white rounded-full shadow-sm transition-transform duration-200 ${editing.isActive ? "translate-x-5" : "translate-x-0"}`} />
                </button>
                <span className="text-sm text-stone-300">{editing.isActive ? "Active — will be used when emails are sent" : "Inactive — will be skipped"}</span>
              </div>

              {/* Send frequency */}
              <div className="border-t border-stone-800 pt-4">
                <label className="block text-[12px] font-semibold text-stone-400 mb-1">Send frequency</label>
                <p className="text-[11px] text-stone-500 mb-3">
                  How often to re-send reminders to this contact after the first email goes out.
                </p>
                {(() => {
                  const presets = FREQUENCY_OPTIONS.filter(o => o.days > 0);
                  const isCustom = !presets.some(o => o.days === editing.sendIntervalDays);
                  return (
                    <div className="flex flex-wrap gap-2 items-center">
                      {presets.map((opt) => (
                        <button
                          key={opt.days}
                          type="button"
                          onClick={() => setEditing((p) => p && ({ ...p, sendIntervalDays: opt.days }))}
                          className={`px-3 py-1.5 text-[12px] font-medium rounded-lg border transition-colors ${
                            editing.sendIntervalDays === opt.days
                              ? "bg-emerald-500 text-white border-emerald-500"
                              : "bg-stone-800 text-stone-300 border-stone-700 hover:border-stone-500"
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                      {/* Custom button — activates the number input */}
                      <button
                        type="button"
                        onClick={() => {
                          if (!isCustom) setEditing((p) => p && ({ ...p, sendIntervalDays: 21 }));
                        }}
                        className={`px-3 py-1.5 text-[12px] font-medium rounded-lg border transition-colors ${
                          isCustom
                            ? "bg-emerald-500 text-white border-emerald-500"
                            : "bg-stone-800 text-stone-300 border-stone-700 hover:border-stone-500"
                        }`}
                      >
                        Custom
                      </button>
                      {/* Number input — only visible when Custom is active */}
                      {isCustom && (
                        <div className="flex items-center gap-1.5 ml-1">
                          <input
                            type="number"
                            min={1}
                            autoFocus
                            value={editing.sendIntervalDays}
                            onChange={(e) => {
                              const n = parseInt(e.target.value, 10);
                              if (!isNaN(n) && n >= 1) setEditing((p) => p && ({ ...p, sendIntervalDays: n }));
                            }}
                            className="w-16 h-8 px-2 text-sm rounded-md border-2 border-emerald-500 focus:outline-none bg-stone-800 text-white text-center font-medium"
                          />
                          <span className="text-[12px] text-stone-500">days</span>
                        </div>
                      )}
                    </div>
                  );
                })()}
              </div>
            </div>
        </Drawer>
      )}
    </div>
  );
}

// ─────────────────────────────────────────────
// PAGE
// ─── Cron status banner ───────────────────────────────────────────────────────
function CronStatusBanner() {
  const { orgSettings } = useData() as any;
  const { lastCronRun, lastCronStats } = orgSettings ?? {};
  const chip = "inline-flex items-center gap-2 h-9 px-3.5 rounded-full border text-[13px]";

  if (!lastCronRun) {
    return (
      <div className={`${chip} bg-card border-stone-800 text-stone-400`}>
        Runs daily at 9:00 AM UTC · <span className="font-medium text-white">no run yet</span>
      </div>
    );
  }

  const runDate   = new Date(lastCronRun);
  const minsAgo   = Math.floor((Date.now() - runDate.getTime()) / 60_000);
  const timeLabel = minsAgo < 60
    ? `${minsAgo}m ago`
    : minsAgo < 1440
    ? `${Math.floor(minsAgo / 60)}h ago`
    : `${Math.floor(minsAgo / 1440)}d ago`;

  const hasErrors = (lastCronStats?.errors?.length ?? 0) > 0;

  return (
    <>
      <div className={`${chip} ${hasErrors ? "bg-rose-500/10 border-rose-500/30 text-rose-300" : "bg-card border-stone-800 text-stone-400"}`}>
        <span className={`w-2 h-2 rounded-full flex-shrink-0 ${hasErrors ? "bg-rose-400" : "bg-emerald-500"}`} />
        <span>
          Last run <strong className="text-white">{timeLabel}</strong>
          {lastCronStats && (
            <> · {lastCronStats.emailsSent} email{lastCronStats.emailsSent !== 1 ? "s" : ""} sent
            {hasErrors && `, ${lastCronStats.errors.length} error${lastCronStats.errors.length !== 1 ? "s" : ""}`}</>
          )}
        </span>
      </div>
      {hasErrors && (
        <details className="basis-full cursor-pointer rounded-lg border border-rose-500/30 bg-rose-500/10 px-3.5 py-2">
          <summary className="text-[13px] text-rose-300 font-medium">View errors</summary>
          <ul className="mt-1.5 space-y-0.5 text-[12px] text-rose-300">
            {lastCronStats.errors.map((e: string, i: number) => <li key={i}>• {e}</li>)}
          </ul>
        </details>
      )}
    </>
  );
}

// ─────────────────────────────────────────────
const MAIL_SOURCE_LABEL: Record<string, string> = { gmail: "Gmail", microsoft: "Microsoft 365", smtp: "SMTP" };

export default function AutomationsPage() {
  const [tab, setTab] = useState<"templates" | "programme">("templates");
  const [mail, setMail] = useState<{ configured: boolean; source?: string } | null>(null);

  useEffect(() => {
    fetch("/api/email/status")
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => { if (data) setMail(data); })
      .catch(() => {});
  }, []);

  const mailOk = mail ? mail.configured : null;
  const chip = "inline-flex items-center gap-2 h-9 px-3.5 rounded-full border text-[13px] font-medium";

  return (
    <div className="px-8 py-8 max-w-[1360px] mx-auto space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold text-white tracking-tight">Automations</h1>
          <p className="text-sm text-stone-400 mt-1">Decide who gets reminders, what they say, and when they go out.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          {mailOk === true && (
            <div className={`${chip} bg-emerald-500/10 border-emerald-500/30 text-emerald-400`}>
              <span className="w-2 h-2 rounded-full bg-emerald-500" />
              Sending from your {MAIL_SOURCE_LABEL[mail?.source ?? ""] ?? "email"} account
            </div>
          )}
          {mailOk === false && (
            <Link href="/settings/email" className={`${chip} bg-amber-500/10 border-amber-500/30 text-amber-400 hover:underline`}>
              <span className="w-2 h-2 rounded-full bg-amber-500" />
              No email account connected
            </Link>
          )}
          <CronStatusBanner />
        </div>
      </div>

      <div className="inline-flex gap-1 p-1 rounded-xl bg-stone-800">
        {(["templates", "programme"] as const).map((t) => (
          <button key={t} onClick={() => setTab(t)}
            className={`h-8 px-4 rounded-lg text-[13px] font-semibold transition-colors ${
              tab === t ? "bg-card text-white shadow-sm" : "text-stone-400 hover:text-stone-200"
            }`}>
            {t === "templates" ? "Email templates" : "Reminder programme"}
          </button>
        ))}
      </div>

      {tab === "templates" && <EmailTemplates />}
      {tab === "programme" && <ReminderProgramme mailOk={mailOk} />}
    </div>
  );
}
