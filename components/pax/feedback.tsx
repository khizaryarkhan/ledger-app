"use client";

/** "Was this right?" under an answer. Nothing is sent until somebody presses, and it says who will read it. */

import { useState } from "react";
import { ThumbsDown, ThumbsUp } from "lucide-react";
import type { ReportRequest } from "@/lib/pax/dyeing/catalog";

export function AnswerFeedback({ conversationId, question, answer, requests }: { conversationId: string | null; question: string; answer: string; requests: ReportRequest[] }) {
  const [step, setStep] = useState<"ask" | "why" | "done">("ask");
  const [note, setNote] = useState("");
  const [err, setErr] = useState("");
  async function send(verdict: "right" | "wrong") {
    setErr("");
    const r = await fetch("/api/pax-console/feedback", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ conversationId: conversationId ?? undefined, verdict, note: note.trim() || undefined, question: question.slice(0, 4000), answer: answer.slice(0, 8000), requests: requests.length ? requests.slice(0, 12) : undefined }) }).catch(() => null);
    if (r?.ok) setStep("done"); else setErr("That was not sent. Try again.");
  }
  if (step === "done") return <p className="text-[12px] text-stone-400">Thank you. {note.trim() ? "Your admin can read what you wrote." : ""}</p>;
  if (step === "why") return (
    <form className="max-w-[68ch] space-y-2" onSubmit={e => { e.preventDefault(); send("wrong"); }}>
      <label className="block text-[12px] text-stone-300">What is wrong, and what should it be?<textarea autoFocus rows={2} maxLength={1000} value={note} onChange={e => setNote(e.target.value)} className="mt-1 w-full rounded-lg border border-stone-700 bg-stone-950 px-2 py-1.5 text-[13px] text-stone-100" /></label>
      <p className="text-[12px] text-stone-400">Your question, this answer and your note go to your admin.</p>
      <button type="submit" className="h-8 rounded-lg bg-primary px-3 text-[13px] font-medium text-white hover:bg-primary-hover">Send</button> <button type="button" onClick={() => setStep("ask")} className="h-8 px-2 text-[13px] text-stone-400">Cancel</button>
      {err && <p role="alert" className="text-[12px] text-rose-400">{err}</p>}
    </form>
  );
  const b = "rounded-md p-1.5 text-stone-500 hover:bg-stone-800 hover:text-stone-200";
  return <div className="flex items-center gap-1 text-[12px] text-stone-500">Was this right?<button type="button" className={b} aria-label="Yes, it was right" title="Yes" onClick={() => send("right")}><ThumbsUp size={13} /></button><button type="button" className={b} aria-label="No, something is wrong" title="No" onClick={() => setStep("why")}><ThumbsDown size={13} /></button>{err && <span role="alert" className="text-rose-400">{err}</span>}</div>;
}
