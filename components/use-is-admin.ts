"use client";

import { useRole } from "@/components/use-role";

/** Whether to offer what only administrators may do. The server decides; this only keeps buttons it would refuse off the screen. */
export function useIsAdmin(): boolean {
  const role = useRole();
  return role === "company_admin" || role === "super_admin";
}
