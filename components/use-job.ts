"use client";

/** What the signed-in person's dye house job lets them do, for hiding what the server would refuse (lib/dyeing/job-duties.ts). */

import { useData } from "@/components/data-provider";
import { holds, jobMayOpen, type Duty } from "@/lib/dyeing/job-duties";
import { isWorkRole, type WorkRole } from "@/lib/dyeing/work-roles";

export function useJob(): { job: WorkRole | null; may: (...duties: Duty[]) => boolean; mayOpen: (href: string) => boolean } {
  const { orgSettings } = useData();
  const job = isWorkRole(orgSettings?.lockedJob) ? orgSettings.lockedJob : null;
  return { job, may: (...d) => holds(job, ...d), mayOpen: href => jobMayOpen(job, href) };
}
