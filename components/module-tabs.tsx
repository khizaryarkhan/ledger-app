"use client";

// The module tabs in the top bar (Receivables, Payables, Accounting, …).
// Wide screens only (xl and up); below that the sidebar's dropdown does the
// same job, fed by the same hook, so the two cannot disagree.
//
// Width budget: every inactive tab is an icon tile, and only the active one
// (and, on very wide screens, all of them) shows its name. That keeps seven
// modules inside the header next to Create, search and the org switcher.

import Link from "next/link";
import { useWorkspaces } from "./use-workspaces";

/** So few that all their names fit on any wide screen. */
const FEW = 3;

export function ModuleTabs() {
  const { workspaces, current } = useWorkspaces();
  // One module (or none) is not a choice: the sidebar already names it.
  if (workspaces.length < 2) return null;
  const named = workspaces.length <= FEW;

  return (
    <nav aria-label="Modules" className="hidden xl:flex items-center gap-1 min-w-0 overflow-hidden ml-2">
      {workspaces.map((w) => {
        const isActive = w.key === current.key;
        return (
          <Link
            key={w.key}
            href={w.href}
            title={w.label}
            aria-label={w.label}
            aria-current={isActive ? "page" : undefined}
            className={
              isActive
                ? "shrink-0 flex items-center gap-2 h-8 pl-1.5 pr-3 rounded-md bg-primary-ink/10 text-primary-ink text-[13px] font-semibold"
                : named
                  ? "shrink-0 flex items-center gap-2 h-8 pl-1.5 pr-3 rounded-md text-stone-300 hover:bg-stone-900 hover:text-stone-50 text-[13px] font-medium transition-colors"
                  : "shrink-0 flex items-center gap-2 h-8 pl-1.5 pr-1.5 min-[2200px]:pr-3 rounded-md text-stone-300 hover:bg-stone-900 hover:text-stone-50 text-[13px] font-medium transition-colors"
            }
          >
            <span
              className={`flex items-center justify-center w-6 h-6 rounded-md ${
                isActive ? w.tileActive : w.tile
              }`}
            >
              <w.Icon size={14} />
            </span>
            <span className={isActive || named ? "" : "hidden min-[2200px]:inline"}>{w.label}</span>
          </Link>
        );
      })}
    </nav>
  );
}
