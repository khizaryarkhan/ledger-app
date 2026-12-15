"use client";

// "Back" must mean back to where the person came from, not to a fixed list.
// A fixed href sends someone who arrived from a customer, a report or the
// dashboard to the wrong place. This goes back in history when this app put
// them here, and falls back to the parent list only for a pasted or bookmarked
// link (nothing of ours to return to).

import type { ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";

function cameFromThisApp(): boolean {
  if (typeof window === "undefined") return false;
  // document.referrer is fixed at the first page load and never updates on
  // in-app navigation, so it cannot say where THIS visit came from. A history
  // longer than one entry means the person navigated here from somewhere.
  return window.history.length > 1;
}

export function BackLink({ fallback, className, children }: { fallback: string; className?: string; children: ReactNode }) {
  const router = useRouter();
  return (
    <Link
      href={fallback}
      className={className}
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
        if (cameFromThisApp()) {
          e.preventDefault();
          router.back();
        }
      }}
    >
      {children}
    </Link>
  );
}
