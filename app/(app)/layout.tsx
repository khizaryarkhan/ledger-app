"use client";

import { useState, useEffect } from "react";
import { usePathname, useRouter } from "next/navigation";
import { Menu, Sun, Moon, PanelLeftClose, PanelLeftOpen } from "lucide-react";
import AuthProvider from "@/components/auth-provider";
import { DataProvider, useData } from "@/components/data-provider";
import { ThemeProvider, useTheme } from "@/components/theme-provider";
import { Sidebar } from "@/components/sidebar";
import { ModuleTabs } from "@/components/module-tabs";
import { OrgSwitcher } from "@/components/org-switcher";
import { CreateMenu } from "@/components/create-menu";
import { ConfigMenu } from "@/components/config-menu";
import { AlertBell } from "@/components/alert-bell";
import { GlobalSearch } from "@/components/global-search";
import { SyncButton } from "@/components/sync-button";
import { Toast } from "@/components/ui";
import { SubscriptionGate } from "@/components/subscription-gate";
import { ModuleGate } from "@/components/module-gate";
import { ImpersonationBanner } from "@/components/impersonation-banner";
import { useJob } from "@/components/use-job";
import { editionHome } from "@/lib/dyehouse-edition";

function ThemeToggle() {
  const { resolved, setPref } = useTheme();
  return (
    <button
      onClick={() => setPref(resolved === "dark" ? "light" : "dark")}
      className="p-2 rounded-md hover:bg-stone-900 text-stone-300 hover:text-primary-ink transition-colors"
      title={`Switch to ${resolved === "dark" ? "light" : "dark"} view · more options in Settings → Appearance`}
      aria-label="Toggle theme"
    >
      {resolved === "dark" ? <Sun size={18} /> : <Moon size={18} />}
    </button>
  );
}

function AppShell({ children }: { children: React.ReactNode }) {
  const { loaded, toastState, clearToast, orgSettings } = useData();
  const { job } = useJob();
  // Search, delay alerts and the QuickBooks/Xero sync show the whole business, so they go with keeping the books (and alerts with buying).
  const office = !job || job.includes("accounts");
  const router = useRouter();
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const pathname = usePathname();

  useEffect(() => {
    if (localStorage.getItem("sidebar-collapsed") === "true") setSidebarCollapsed(true);
  }, []);

  // Dyehouse edition: the receivables dashboard is where sign-in lands, so send it on to the dyehouse instead.
  const sendHome = loaded && (!!orgSettings.dyehouseEdition || (!!job && !job.includes("accounts"))) && pathname === "/dashboard";
  useEffect(() => {
    if (sendHome) router.replace(editionHome(orgSettings.enabledModules, !!(job ?? orgSettings.workRoles)?.length));
  }, [sendHome, router, orgSettings.enabledModules, orgSettings.workRoles, job]);

  const toggleSidebar = () => {
    setSidebarCollapsed(v => {
      localStorage.setItem("sidebar-collapsed", String(!v));
      return !v;
    });
  };
  const isAdminRoute  = pathname === "/admin" || pathname.startsWith("/admin/");
  const isReportRoute = pathname === "/ar-report" || pathname.startsWith("/ar-report/");

  if (!loaded || sendHome) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-stone-950">
        <div className="text-stone-500 text-sm">Loading…</div>
      </div>
    );
  }

  // Admin portal and print report get their own clean shell — no sidebar/org-switcher
  if (isAdminRoute || isReportRoute) {
    return (
      <div className="min-h-screen bg-white">
        {children}
        <Toast toast={toastState} onClose={clearToast} />
      </div>
    );
  }

  return (
    <div className="min-h-screen flex bg-stone-950 text-stone-100">
      {/* Mobile backdrop — tap to close sidebar */}
      {mobileNavOpen && (
        <div
          className="fixed inset-0 z-40 bg-black/60 md:hidden"
          onClick={() => setMobileNavOpen(false)}
          aria-hidden="true"
        />
      )}

      <Sidebar isOpen={mobileNavOpen} onClose={() => setMobileNavOpen(false)} collapsed={sidebarCollapsed} />

      <div className="flex-1 flex flex-col overflow-hidden min-w-0">
        {/* Top bar */}
        <header className="h-11 shrink-0 border-b border-stone-800 bg-nav flex items-center px-3 gap-1">
          {/* Desktop sidebar toggle */}
          <button
            className="hidden md:flex p-2 rounded-md hover:bg-stone-900 text-stone-300 hover:text-primary-ink transition-colors"
            onClick={toggleSidebar}
            aria-label={sidebarCollapsed ? "Expand sidebar" : "Collapse sidebar"}
          >
            {sidebarCollapsed ? <PanelLeftOpen size={18} /> : <PanelLeftClose size={18} />}
          </button>
          {/* Mobile hamburger */}
          <button
            className="md:hidden p-2 rounded-md hover:bg-stone-900 text-stone-300 hover:text-primary-ink transition-colors"
            onClick={() => setMobileNavOpen(true)}
            aria-label="Open menu"
          >
            <Menu size={18} />
          </button>
          <div className="ml-1"><CreateMenu /></div>
          {office && <div className="ml-2 hidden sm:block"><GlobalSearch /></div>}
          <ModuleTabs />
          <div className="flex-1" />
          <div className="flex items-center gap-1.5">
            {(office || job.includes("buyer")) && <AlertBell />}
            <ThemeToggle />
            <ConfigMenu />
            {office && <SyncButton />}
            <OrgSwitcher />
          </div>
        </header>

        <main className="flex-1 overflow-y-auto">
          <SubscriptionGate><ModuleGate>{children}</ModuleGate></SubscriptionGate>
        </main>
        <ImpersonationBanner />
      </div>

      <Toast toast={toastState} onClose={clearToast} />
    </div>
  );
}

export default function AppLayout({ children }: { children: React.ReactNode }) {
  return (
    <AuthProvider>
      <DataProvider>
        <ThemeProvider>
          <AppShell>{children}</AppShell>
        </ThemeProvider>
      </DataProvider>
    </AuthProvider>
  );
}
