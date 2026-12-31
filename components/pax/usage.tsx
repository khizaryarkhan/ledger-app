"use client";

/** For admins: who used PAX in the last 30 days, what it cost, and the answers people said were wrong. */

import { useEffect, useState } from "react";
import { Section } from "@/components/form-kit";
import { fmt, formatDateShort } from "@/lib/format";

type Usage = { people: { name: string; answers: number; tokens: number; costUsd: number | null; unpriced: number; failed: number; seconds: number | null }[]; wrong: { id: string; by: string | null; question: string; note: string | null; at: string }[]; marks: { right: number; wrong: number } };

export function PaxUsage() {
  const [u, setU] = useState<Usage | null>(null);
  const [err, setErr] = useState("");
  useEffect(() => { fetch("/api/pax-console/usage").then(async r => { const d = await r.json().catch(() => null); if (r.ok && d?.people) setU(d); else setErr(d?.error || "Could not load the usage."); }).catch(() => setErr("Could not load the usage.")); }, []);
  if (err) return <p className="text-[13px] text-rose-400">{err}</p>;
  if (!u) return null;
  const td = "py-1.5 pr-4", right = `${td} text-right tabular-nums`;
  return (
    <>
      <Section title="Use in the last 30 days" desc={`${u.marks.right + u.marks.wrong ? `${u.marks.right} answers marked right, ${u.marks.wrong} marked wrong. ` : ""}Cost is an estimate from the model's list price.`}>
        {u.people.length ? <div className="overflow-x-auto"><table className="w-full text-[12px] text-stone-200">
          <thead><tr className="text-stone-400"><th className={`${td} text-left`}>Person</th><th className={right}>Answers</th><th className={right}>Not finished</th><th className={right}>Average seconds</th><th className={right}>Words read and written (tokens)</th><th className={right}>Cost (USD)</th></tr></thead>
          <tbody>{u.people.map((p, i) => <tr key={i} className="border-t border-stone-800"><td className={td}>{p.name}</td><td className={right}>{p.answers}</td><td className={right}>{p.failed}</td><td className={right}>{p.seconds == null ? "–" : fmt.qty(Math.round(p.seconds * 10) / 10)}</td><td className={right}>{p.tokens.toLocaleString("en-US")}</td><td className={right} title={p.unpriced ? `${p.unpriced} answers used a model whose price is not known` : undefined}>{p.costUsd == null ? "not known" : fmt.num2(p.costUsd)}{p.costUsd != null && p.unpriced ? " +" : ""}</td></tr>)}</tbody>
        </table></div> : <p className="text-[13px] text-stone-400">Nobody has asked anything yet.</p>}
      </Section>
      {u.wrong.length > 0 && <Section title="Marked as wrong" desc="Newest first. Each one is worth turning into a test question."><ul className="space-y-2 text-[13px]">{u.wrong.map(w => <li key={w.id} className="rounded-lg border border-stone-800 px-3 py-2"><p className="text-stone-100">{w.question}</p>{w.note && <p className="text-stone-300">{w.note}</p>}<p className="text-[12px] text-stone-500">{w.by ?? "Someone who has left"}, {formatDateShort(new Date(w.at))}</p></li>)}</ul></Section>}
    </>
  );
}
