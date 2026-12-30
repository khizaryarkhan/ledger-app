"use client";

/** "Switch to" (lib/impersonation.ts): open the app as another user, read-only, and come back to the page it was started from. */
const RETURN_KEY = "pa:switchedFrom";

export async function switchToUser(userId: string, updateSession: (data: any) => Promise<any>): Promise<string | null> {
  const res = await fetch("/api/org/impersonate", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ userId }),
  }).catch(() => null);
  const d = await res?.json().catch(() => null);
  if (!res?.ok || !d?.ticket) return d?.error || "Could not switch to this user.";
  await updateSession({ impersonationTicket: d.ticket });
  try { sessionStorage.setItem(RETURN_KEY, window.location.pathname); } catch { /* returns to Team instead */ }
  window.location.href = "/dashboard";   // sign-in rules send each kind of login to its own first page
  return null;
}

/** Where "Return to my account" goes. Only ever a path of this app. */
export function switchedFrom(fallback: string): string {
  try {
    const from = sessionStorage.getItem(RETURN_KEY);
    sessionStorage.removeItem(RETURN_KEY);
    if (from && /^\/[a-z]/.test(from)) return from;
  } catch { /* no storage */ }
  return fallback;
}
