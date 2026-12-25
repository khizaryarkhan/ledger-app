"use client";

import { useSession } from "next-auth/react";

/** Whether to offer what only administrators may do. The server decides; this only keeps buttons it would refuse off the screen. */
export function useIsAdmin(): boolean {
  const { data: session } = useSession();
  const role = (session?.user as { role?: string } | undefined)?.role;
  return role === "company_admin" || role === "super_admin";
}
