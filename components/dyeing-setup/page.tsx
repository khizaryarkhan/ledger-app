"use client";

/**
 * Getting started: everything a new dye house sets up, on one page, each opened right here in a drawer. Steps are ticked by the records
 * themselves (lib/dyeing/setup.ts). Below it, the first job from the truck to the invoice.
 */

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { ArrowRight, Building2, Check, Droplets, Factory, Layers, Loader2, Tag, Users, UserPlus, type LucideIcon } from "lucide-react";
import { Button, Toast } from "@/components/ui";
import { ListPage, ListPageHeader } from "@/components/list-view";
import { PartyDrawer } from "@/components/party-drawer";
import { MaterialDrawer } from "@/components/customer-stock/material-drawer";
import { RatesDrawer } from "@/components/customer-stock/rates-drawer";
import { UserDrawer } from "@/components/dyehouse-users/user-drawer";
import { MachinesDrawer } from "@/components/dyeing-setup/machines-drawer";
import { IngredientsDrawer } from "@/components/dyeing-setup/ingredients-drawer";
import { Ring } from "@/components/dyeing-setup/ring";
import { firstJob, setupReady, setupSteps, type SetupFacts, type SetupKey, type SetupStep } from "@/lib/dyeing/setup";

const ICON: Record<SetupKey, LucideIcon> = { company: Building2, machines: Factory, customers: Users, fabrics: Layers, ingredients: Droplets, rates: Tag, people: UserPlus };

export function DyeingSetup() {
  const router = useRouter();
  const [facts, setFacts] = useState<SetupFacts | null>(null);
  const [err, setErr] = useState("");
  const [open, setOpen] = useState<SetupKey | null>(null);
  const [toast, setToast] = useState<{ message: string; type: string } | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/customer-stock/setup"), d = await r.json().catch(() => null);
      if (!r.ok || typeof d?.machines !== "number") throw new Error(d?.error || "Could not read your setup.");
      setFacts(d); setErr("");
    } catch (e) { setErr(e instanceof Error ? e.message : "Could not read your setup."); }
  }, []);
  useEffect(() => { load(); }, [load]);

  const close = () => { setOpen(null); load(); };
  const done = (message: string, type = "success") => { setToast({ message, type }); close(); };
  const start = (key: SetupKey) => (key === "company" ? router.push("/settings/company") : setOpen(key));

  const steps = facts ? setupSteps(facts) : [], needed = steps.filter(s => s.needed), later = steps.filter(s => !s.needed);
  const next = steps.find(s => !s.done), ready = !!facts && setupReady(facts), journey = facts ? firstJob(facts) : [], at = journey.findIndex(j => !j.done);

  return (
    <ListPage>
      <ListPageHeader title="Getting started" subtitle="Set up your dye house here, then run your first job.">
        <Button variant="ghost" size="sm" onClick={() => router.push("/supply-chain/guide")}>How to</Button>
      </ListPageHeader>
      <div className="flex-1 overflow-y-auto px-6 py-5">
        {!facts ? (err ? <p role="alert" className="text-[13px] text-rose-400">{err}</p>
          : <div className="flex items-center justify-center gap-2 py-10 text-[13px] text-stone-500"><Loader2 size={15} className="animate-spin" /> Loading…</div>) : (
          <div className="mx-auto max-w-[1100px] space-y-7">
            <section className="flex flex-wrap items-center gap-5 rounded-lg border border-stone-800 bg-card px-5 py-4">
              <Ring done={steps.filter(s => s.done).length} of={steps.length} size={76} />
              <div className="min-w-0 flex-1 basis-[280px]">
                <p className="text-[18px] font-semibold text-stone-100">{!next ? "Everything is set up" : ready ? "You are ready for your first job" : `Next: ${next.title.toLowerCase()}`}</p>
                <p className="text-[13px] text-stone-400">{!next ? "Add more at any time from the menu." : ready ? `Whenever you like: ${later.filter(s => !s.done).map(s => s.title.toLowerCase()).join(", ")}.` : next.why}</p>
              </div>
              {ready && at >= 0 ? <Button onClick={() => router.push(journey[at].href)}>{journey[at].button}</Button> : next && <Button onClick={() => start(next.key)}>{next.button}</Button>}
            </section>
            <Group title="Before your first job" steps={needed} next={next?.key} onOpen={start} />
            <Group title="Whenever you are ready" steps={later} next={next?.key} onOpen={start} />
            <section>
              <h2 className="mb-2 text-[15px] font-semibold text-stone-100">Your first job, step by step</h2>
              <ol className="grid gap-2 sm:grid-cols-2 lg:grid-cols-6">
                {journey.map((j, i) => (
                  <li key={j.title} className={`rounded-lg border bg-card px-3 py-3 ${i === at && ready ? "border-emerald-600" : "border-stone-800"}`}>
                    <Mark done={j.done} n={i + 1} />
                    <p className="mt-2 text-[13px] font-semibold text-stone-100">{j.title}</p>
                    <p className="text-[12px] text-stone-400">{j.text}</p>
                    {i === at && ready && <Link href={j.href} className="mt-1.5 inline-flex items-center gap-1 text-[12px] font-semibold text-primary-ink hover:underline">{j.button} <ArrowRight size={12} /></Link>}
                  </li>
                ))}
              </ol>
            </section>
          </div>
        )}
      </div>
      {open === "machines" && <MachinesDrawer onClose={close} onDone={done} />}
      {open === "ingredients" && <IngredientsDrawer onClose={close} onDone={done} />}
      {open === "customers" && <PartyDrawer type="customers" onClose={close} onCreated={() => done("Customer added.")} />}
      {open === "fabrics" && <MaterialDrawer onClose={close} onSaved={() => done("Fabric added.")} />}
      {open === "rates" && <RatesDrawer onClose={close} />}
      {open === "people" && <UserDrawer user={null} own={false} onClose={close} onChanged={load} onSaved={done} />}
      <Toast toast={toast} onClose={() => setToast(null)} />
    </ListPage>
  );
}

function Mark({ done, n }: { done: boolean; n: number }) {
  return done ? <span className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-emerald-600 text-white" aria-label="Done"><Check size={14} /></span>
    : <span className="inline-flex h-6 w-6 items-center justify-center rounded-full border border-stone-600 text-[12px] font-semibold tabular-nums text-stone-300">{n}</span>;
}

function Group({ title, steps, next, onOpen }: { title: string; steps: SetupStep[]; next?: SetupKey; onOpen: (key: SetupKey) => void }) {
  return (
    <section>
      <h2 className="mb-2 text-[15px] font-semibold text-stone-100">{title}</h2>
      <ul className="grid gap-3 sm:grid-cols-2">
        {steps.map(s => {
          const Icon = ICON[s.key];
          return (
            <li key={s.key} className={`flex gap-3.5 rounded-lg border bg-card p-4 ${s.key === next ? "border-emerald-600" : "border-stone-800"}`}>
              <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-lg ${s.done ? "bg-emerald-600 text-white" : "bg-stone-800 text-stone-300"}`}>{s.done ? <Check size={18} /> : <Icon size={18} />}</span>
              <div className="min-w-0 flex-1">
                <p className="text-[15px] font-semibold text-stone-100">{s.title}</p>
                <p className="text-[13px] text-stone-400">{s.why}</p>
                <div className="mt-2.5 flex flex-wrap items-center gap-3">
                  <Button size="sm" variant={s.key === next ? "primary" : "secondary"} onClick={() => onOpen(s.key)}>{s.button}</Button>
                  <span className={`text-[12px] ${s.done ? "text-emerald-400" : "text-stone-500"}`}>{s.state}</span>
                </div>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
