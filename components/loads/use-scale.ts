"use client";

/** A weighing scale on this computer's serial or USB-serial port (Chrome and Edge on a computer; Android tablets and iPads cannot do it). */

import { useCallback, useEffect, useRef, useState } from "react";
import { readScaleLine, settled, takeLines, type ScaleReading } from "@/lib/dyeing/scale";

type Port = { open(o: { baudRate: number }): Promise<void>; close(): Promise<void>; readable: ReadableStream<Uint8Array> | null };
type Serial = { requestPort(): Promise<Port>; getPorts(): Promise<Port[]> };
const serialOf = () => (typeof navigator === "undefined" ? undefined : (navigator as unknown as { serial?: Serial }).serial);

export const SPEEDS = [1200, 2400, 4800, 9600, 19200, 38400];
const KEY = "scale-speed", STALE_MS = 3000;

export function useScale() {
  const [supported, setSupported] = useState(false);
  const [speed, setSpeedState] = useState(9600);
  const [on, setOn] = useState(false);
  const [now, setNow] = useState<ScaleReading | null>(null);
  const [steady, setSteady] = useState<ScaleReading | null>(null);
  const [err, setErr] = useState("");
  const stop = useRef<(() => Promise<void>) | null>(null);

  useEffect(() => {
    setSupported(!!serialOf());
    const saved = Number(window.localStorage.getItem(KEY));
    if (SPEEDS.includes(saved)) setSpeedState(saved);
    return () => { void stop.current?.(); };
  }, []);
  const setSpeed = (n: number) => { setSpeedState(n); window.localStorage.setItem(KEY, String(n)); };

  const disconnect = useCallback(async () => { await stop.current?.(); }, []);
  const connect = useCallback(async () => {
    const serial = serialOf();
    if (!serial || stop.current) return;
    setErr("");
    let port: Port;
    try { port = await serial.requestPort(); await port.open({ baudRate: speed }); }
    catch (e) { if ((e as Error)?.name !== "NotFoundError") setErr("Could not open that port. Is another program using the scale?"); return; }
    const reader = port.readable!.getReader(), decode = new TextDecoder("latin1");
    let rest = "", last: ScaleReading[] = [], ended = false, heard = Date.now();
    // An old weight must never be taken for the one on the scale now.
    const watch = setInterval(() => { if (Date.now() - heard > STALE_MS) { last = []; setNow(null); setSteady(null); } }, 1000);
    const end = async (why = "") => {
      if (ended) return;
      ended = true; stop.current = null; clearInterval(watch);
      setOn(false); setNow(null); setSteady(null); setErr(why);
      await reader.cancel().catch(() => {}); reader.releaseLock(); await port.close().catch(() => {});
    };
    stop.current = () => end();
    setOn(true);
    void (async () => {
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          const got = takeLines(rest, decode.decode(value, { stream: true }));
          rest = got.rest;
          for (const line of got.lines) {
            const r = readScaleLine(line);
            heard = Date.now();
            last = r ? [...last, r].slice(-5) : [];
            setNow(r); setSteady(settled(last));
          }
        }
        await end();
      } catch { await end("The scale was disconnected."); }
    })();
  }, [speed]);

  return { supported, on, now, steady, err, speed, setSpeed, connect, disconnect };
}
export type Scale = ReturnType<typeof useScale>;
