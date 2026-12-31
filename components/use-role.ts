"use client";

import { useSession } from "next-auth/react";
import { useOptionalData } from "@/components/data-provider";
import { shownRole } from "@/lib/roles";

/**
 * The signed-in person's role in the organisation they are working in, as the server judges it now. The role kept in the session is the one
 * from when they signed in, so somebody just made an admin kept seeing the smaller screens until they signed in again. For display only.
 */
export function useRole(): string | undefined {
  const { data: session } = useSession();
  const here = useOptionalData()?.orgSettings?.memberRole;
  return shownRole((session?.user as { role?: string } | undefined)?.role, here);
}
