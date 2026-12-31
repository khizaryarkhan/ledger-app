"use client";

import { useEffect, useState, useCallback } from "react";
import { RefreshCw } from "lucide-react";
import { useSession } from "next-auth/react";
import { useRole } from "@/components/use-role";

type Source = "qbo" | "xero";

export function SyncButton() {
  const { data: session } = useSession();
  const [source, setSource]   = useState<Source | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [notice, setNotice]   = useState<{ ok: boolean; msg: string } | null>(null);

  // Detect which integration is connected once on mount
  useEffect(() => {
    Promise.all([
      fetch("/api/qbo/sync").then(r => r.json()).catch(() => ({ connected: false })),
      fetch("/api/xero/sync").then(r => r.json()).catch(() => ({ connected: false })),
    ]).then(([qbo, xero]) => {
      if (qbo.connected) setSource("qbo");
      else if (xero.connected) setSource("xero");
    });
  }, []);

  const label = source === "qbo" ? "QuickBooks" : "Xero";

  const trigger = useCallback(async () => {
    if (!source || syncing) return;
    setSyncing(true);
    setNotice(null);
    try {
      const res = await fetch(`/api/${source}/sync`, { method: "POST" });
      if (res.ok) {
        setNotice({ ok: true, msg: `${label} synced` });
      } else {
        const d = await res.json().catch(() => ({}));
        setNotice({ ok: false, msg: d.error ?? "Sync failed" });
      }
    } catch {
      setNotice({ ok: false, msg: "Sync failed" });
    } finally {
      setSyncing(false);
      setTimeout(() => setNotice(null), 4000);
    }
  }, [source, syncing, label]);

  // Starting a sync is an admin action on the server (requireOrgAdmin), so don't
  // offer a button that would only answer "Admins only".
  const role = useRole();
  const isAdmin = role === "company_admin" || role === "super_admin";
  if (!source || !isAdmin) return null;

  return (
    <div className="flex items-center gap-2">
      {notice && (
        <span className={`text-[11px] font-medium px-2 py-0.5 rounded-md ${notice.ok ? "text-emerald-400 bg-emerald-500/10" : "text-rose-400 bg-rose-500/10"}`}>
          {notice.msg}
        </span>
      )}
      <button
        onClick={trigger}
        disabled={syncing}
        title={`Sync ${label} now`}
        className="flex items-center gap-1.5 h-8 px-3 text-[12px] font-medium rounded-md border border-stone-700 text-stone-300 hover:text-primary-ink hover:border-primary-ink/40 hover:bg-blue-500/5 transition-colors disabled:opacity-50"
      >
        <RefreshCw size={11} className={syncing ? "animate-spin text-emerald-400" : ""} />
        {syncing ? "Syncing…" : `Sync ${label}`}
      </button>
    </div>
  );
}
