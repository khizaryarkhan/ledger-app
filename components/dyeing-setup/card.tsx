"use client";

/** On My Work, for an admin, until the dye house can run its first job: how far the setup is and one button to go on. */

import Link from "next/link";
import { useEffect, useState } from "react";
import { ArrowRight } from "lucide-react";
import { Ring } from "@/components/dyeing-setup/ring";
import { setupReady, setupSteps, type SetupFacts } from "@/lib/dyeing/setup";

export function SetupCard() {
  const [facts, setFacts] = useState<SetupFacts | null>(null);
  // Extra on this page: when it cannot be read, or this person is not an admin, nothing is shown.
  useEffect(() => { fetch("/api/customer-stock/setup").then(r => (r.ok ? r.json() : null)).then(d => { if (d && typeof d.machines === "number") setFacts(d); }).catch(() => {}); }, []);
  if (!facts || setupReady(facts)) return null;
  const needed = setupSteps(facts).filter(s => s.needed), next = needed.find(s => !s.done);
  return (
    <Link href="/supply-chain/setup" className="mx-auto mb-4 flex max-w-[1100px] items-center gap-4 rounded-lg border border-emerald-700/60 bg-card px-4 py-3 hover:border-emerald-600">
      <Ring done={needed.filter(s => s.done).length} of={needed.length} />
      <span className="min-w-0 flex-1">
        <span className="block text-[15px] font-semibold text-stone-100">Get your dye house ready</span>
        <span className="block text-[13px] text-stone-400">{next ? `Next: ${next.title.toLowerCase()}. ${next.why}` : ""}</span>
      </span>
      <span className="inline-flex shrink-0 items-center gap-1 text-[13px] font-semibold text-primary-ink">Go on <ArrowRight size={14} /></span>
    </Link>
  );
}
