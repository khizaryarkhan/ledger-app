"use client";

import { useEffect, useState } from "react";
import { useData } from "@/components/data-provider";
import { localToday } from "@/lib/format";
import {
  RANGE_PRESETS, AS_OF_PRESETS, rangeForPreset, asOfForPreset, type RangePresetKey, type AsOfPresetKey,
} from "@/lib/accounting/report-periods";

const RANGE_KEYS: readonly string[] = RANGE_PRESETS.map((p) => p.value);
const ASAT_KEYS: readonly string[] = AS_OF_PRESETS.map((p) => p.value);

/**
 * A report period: a named preset ("This fiscal year to date") that follows the organisation's fiscal year, or
 * custom dates. Typing a date switches the preset to Custom. One implementation, so every report opens on the same
 * period and moves the same way.
 */
export function useRangePeriod(initial: RangePresetKey = "this_fy_to_date") {
  const { orgSettings } = useData();
  const fym = orgSettings.fiscalYearStartMonth || 1;
  const first = rangeForPreset(initial, localToday(), fym);
  const [preset, setPreset] = useState<RangePresetKey>(initial);
  const [from, setFromState] = useState(first?.from ?? localToday());
  const [to, setToState] = useState(first?.to ?? localToday());

  // A preset follows the fiscal year once it is known; "Custom" leaves the dates alone.
  useEffect(() => {
    if (preset === "custom") return;
    const r = rangeForPreset(preset, localToday(), fym);
    if (r) { setFromState(r.from); setToState(r.to); }
  }, [preset, fym]);

  return {
    preset, from, to,
    setPreset: (p: string) => setPreset((RANGE_KEYS.includes(p) ? p : "custom") as RangePresetKey),
    setFrom: (v: string) => { setFromState(v); setPreset("custom"); },
    setTo: (v: string) => { setToState(v); setPreset("custom"); },
    /** Set both ends at once (a saved view, a drill-in link). */
    setRange: (f: string, t: string) => { setFromState(f); setToState(t); setPreset("custom"); },
  };
}

/** The same for a point-in-time report ("As at"). */
export function useAsAtPeriod(initial: AsOfPresetKey = "today") {
  const { orgSettings } = useData();
  const fym = orgSettings.fiscalYearStartMonth || 1;
  const first = asOfForPreset(initial, localToday(), fym);
  const [preset, setPreset] = useState<AsOfPresetKey>(initial);
  const [asOf, setAsOfState] = useState(first?.asOf ?? localToday());

  useEffect(() => {
    if (preset === "custom") return;
    const a = asOfForPreset(preset, localToday(), fym);
    if (a) setAsOfState(a.asOf);
  }, [preset, fym]);

  return {
    preset, asOf,
    setPreset: (p: string) => setPreset((ASAT_KEYS.includes(p) ? p : "custom") as AsOfPresetKey),
    setAsOf: (v: string) => { setAsOfState(v); setPreset("custom"); },
  };
}
