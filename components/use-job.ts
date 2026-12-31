"use client";

/** What the signed-in person's dye house job, or jobs, let them do, for hiding what the server would refuse (lib/dyeing/job-duties.ts). */

import { useOptionalData } from "@/components/data-provider";
import { holds, jobMayOpen, type Duty } from "@/lib/dyeing/job-duties";
import type { WorkRole } from "@/lib/dyeing/work-roles";

export function useJob(): { job: readonly WorkRole[] | null; may: (...duties: Duty[]) => boolean; mayOpen: (href: string) => boolean } {
  // A floor login has no app shell around it and no job here: its own limits are in requireOrg (allowFloor).
  const job = useOptionalData()?.orgSettings?.lockedJobs ?? null;
  return { job, may: (...d) => holds(job, ...d), mayOpen: href => jobMayOpen(job, href) };
}
