"use client";

/**
 * Floor shell: the whole app for a `floor` login. No sidebar and no app data provider
 * (it calls many APIs this login cannot reach): just who is signed in, and sign out.
 */

import { signOut, useSession } from "next-auth/react";
import { LogOut } from "lucide-react";
import AuthProvider from "@/components/auth-provider";
import { ThemeProvider } from "@/components/theme-provider";
import { ImpersonationBanner } from "@/components/impersonation-banner";

function Bar() {
  const { data } = useSession();
  return (
    <header className="h-11 flex-shrink-0 flex items-center justify-between gap-3 px-6 border-b border-stone-800 bg-nav">
      <span className="text-[13px] text-stone-400 truncate">{data?.user?.name}</span>
      <button onClick={() => signOut({ callbackUrl: "/login" })}
        className="h-8 px-3 rounded-md ring-1 ring-stone-700 bg-stone-800 text-[12px] text-stone-300 hover:text-stone-100 flex items-center gap-1.5">
        <LogOut size={13} /> Sign out
      </button>
    </header>
  );
}

export default function FloorLayout({ children }: { children: React.ReactNode }) {
  return (
    <AuthProvider>
      <ThemeProvider>
        <div className="h-screen bg-stone-950 text-stone-100 overflow-hidden">
          <Bar />
          {children}
        </div>
        <ImpersonationBanner />
      </ThemeProvider>
    </AuthProvider>
  );
}
