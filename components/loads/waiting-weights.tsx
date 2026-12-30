"use client";

/** Says when the internet is down, and sends the weights that were saved meanwhile (lib/dyeing/waiting-weights.ts). Draws nothing otherwise. */

import { useCallback, useEffect, useRef, useState } from "react";
import { WifiOff } from "lucide-react";
import { askConfirm } from "@/lib/dialogs";
import { decide, dropWaiting, fingerprint, markProblem, readWaiting, WAITING_CHANGED, WHY, type Waiting } from "@/lib/dyeing/waiting-weights";

const RETRY_MS = 20_000;

/** True when it was sent or needs nothing more; false when the internet is still down. */
async function send(w: Waiting): Promise<boolean> {
  const url = `/api/production/batches/${w.batchId}/ingredients`;
  try {
    const got = await fetch(url, { cache: "no-store" });
    if (got.status >= 500) return false;
    const state = await got.json().catch(() => null);
    if (!got.ok || !state) { markProblem(w.batchId, state?.error || "This batch could not be opened."); return true; }
    const what = decide(w, { consumed: !!state.consumed, saved: fingerprint((state.lines ?? []).map((l: any) => ({ itemId: l.itemId, picks: l.weighed?.picks ?? [] }))) });
    if (what === "done") { dropWaiting(w.batchId); return true; }
    if (what !== "send") { markProblem(w.batchId, WHY[what]); return true; }
    const put = await fetch(url, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ lines: w.lines }) });
    if (put.status >= 500) return false;
    if (put.ok) dropWaiting(w.batchId);
    else markProblem(w.batchId, (await put.json().catch(() => null))?.error || "The weights were refused.");
    return true;
  } catch { return false; }
}

export function WaitingWeights({ nameOf, onSent }: { nameOf: (batchId: string) => string; onSent: (names: string[]) => void }) {
  const [offline, setOffline] = useState(false);
  const [list, setList] = useState<Waiting[]>([]);
  const sending = useRef(false);
  const latest = useRef({ nameOf, onSent });
  latest.current = { nameOf, onSent };

  const flush = useCallback(async () => {
    const todo = readWaiting().filter(w => !w.problem);
    if (sending.current || !navigator.onLine || !todo.length) return;
    sending.current = true;
    for (const w of todo) if (!(await send(w))) break;
    sending.current = false;
    const left = new Set(readWaiting().map(w => w.batchId)), gone = todo.filter(w => !left.has(w.batchId));
    if (gone.length) latest.current.onSent(gone.map(w => latest.current.nameOf(w.batchId)));
  }, []);

  useEffect(() => {
    const read = () => { setOffline(!navigator.onLine); setList(readWaiting()); };
    const back = () => { read(); flush(); };
    back();
    window.addEventListener("online", back); window.addEventListener("offline", read); window.addEventListener(WAITING_CHANGED, read);
    const t = setInterval(flush, RETRY_MS);
    return () => { window.removeEventListener("online", back); window.removeEventListener("offline", read); window.removeEventListener(WAITING_CHANGED, read); clearInterval(t); };
  }, [flush]);

  const waiting = list.filter(w => !w.problem), stuck = list.filter(w => w.problem);
  if (!offline && !list.length) return null;
  return (
    <div role="status" className="border-b border-stone-800 px-6 py-2 space-y-1 text-[13px] flex-shrink-0">
      {(offline || waiting.length > 0) && (
        <p className="flex items-center gap-2 text-amber-400"><WifiOff size={15} />
          {offline ? "No internet. You can keep weighing a batch that is open." : "Waiting for the internet."}
          {waiting.length > 0 && ` Kept on this device until it can be sent: ${waiting.map(w => nameOf(w.batchId)).join(", ")}.`}
        </p>
      )}
      {stuck.map(w => (
        <p key={w.batchId} className="text-rose-400">Weights of {nameOf(w.batchId)} were not saved. {w.problem}{" "}
          <button type="button" className="text-sky-400 hover:underline" onClick={async () => { if (await askConfirm("Remove these weights from this device? They were never saved.")) dropWaiting(w.batchId); }}>Remove</button>
        </p>
      ))}
    </div>
  );
}
