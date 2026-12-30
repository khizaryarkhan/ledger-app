"use client";

/** What the signed-in person's dye house job lets them do, for hiding what the server would refuse (lib/dyeing/job-duties.ts). */

import { useOptionalData } from "@/components/data-provider";
import { holds, jobMayOpen, type Duty } from "@/lib/dyeing/job-duties";
import { isWorkRole, type WorkRole } from "@/lib/dyeing/work-roles";

export function useJob(): { job: WorkRole | null; may: (...duties: Duty[]) => boolean; mayOpen: (href: string) => boolean } {
  // A floor login has no app shell around it and no single job: its own limits are in requireOrg (allowFloor).
  const orgSettings = useOptionalData()?.orgSettings;
  const job = isWorkRole(orgSettings?.lockedJob) ? orgSettings.lockedJob : null;
  return { job, may: (...d) => holds(job, ...d), mayOpen: href => jobMayOpen(job, href) };
}
