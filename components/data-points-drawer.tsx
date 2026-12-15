"use client";

/**
 * Data points mapping (Settings -> Integrations -> QuickBooks Online -> Data points).
 *
 * The admin says where Rep and Region live in QuickBooks (Class, Location or a sales-form custom
 * field) and which Ledger rep / region each value there means. Reps and regions are never created
 * or changed here: this only points values at the ones that already exist, so every login keeps
 * working. Rules and matching: lib/data-points/rules.ts. API: /api/data-points.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { Loader, RefreshCw } from "lucide-react";
import { Drawer, DrawerFooter, SelectField, tableHead } from "@/components/form-kit";
import {
  normName, suggestMatch, parseFieldKey, fieldKey, isListLike, MAX_LIST_VALUES,
  type DataPointKey, type DiscoveredField, type LineRule, type ApplyMode, type Target,
} from "@/lib/data-points/rules";

interface SavedMapping {
  dataPoint: DataPointKey; sourceKind: string; sourceRef: string | null; sourceLabel: string | null;
  lineRule: LineRule; mode: ApplyMode;
}
interface SavedValue { dataPoint: DataPointKey; sourceValue: string; valueKey: string; targetId: string | null; skipped: boolean }
interface Settings { backfillStatus: string; backfillDone: number; backfillError: string | null }
interface Config {
  connected: boolean; mappings: SavedMapping[]; values: SavedValue[];
  targets: { rep: Target[]; region: Target[] }; settings: Settings | null;
}
interface Discover {
  sampleSize: number; fields: DiscoveredField[]; suggested: Record<DataPointKey, string | null>;
  classesInCompany: number;
}
interface PointState {
  field: string; // "none" or a field key
  lineRule: LineRule; mode: ApplyMode;
  /** normName(value) -> target id, "__skip", or "" (explicitly unchosen). Absent = use the automatic answer. */
  picks: Record<string, string>;
}
interface SaveResult {
  backfill: "none" | "started" | "running" | "done";
  summary: { updated: { customers: number; projects: number }; conflictedTotal: number;
    unmapped: Record<DataPointKey, { value: string; count: number }[]> } | null;
}

const POINTS: { key: DataPointKey; name: string; hint: string; noun: string }[] = [
  { key: "rep", name: "Sales rep", hint: "Decides whose login sees a project or customer.", noun: "rep" },
  { key: "region", name: "Region", hint: "Used for regional grouping and reports.", noun: "region" },
];
const SKIP = "__skip";

function defaultPoint(): PointState {
  return { field: "none", lineRule: "largest", mode: "fill_blanks", picks: {} };
}

/** Saved mapping first, else the field whose values look like the company's own list, else manual. */
function initialState(cfg: Config, d: Discover): Record<DataPointKey, PointState> {
  const out = { rep: defaultPoint(), region: defaultPoint() };
  for (const p of POINTS) {
    const m = cfg.mappings.find((x) => x.dataPoint === p.key);
    if (m) {
      const picks: Record<string, string> = {};
      for (const v of cfg.values) if (v.dataPoint === p.key) picks[v.valueKey] = v.skipped ? SKIP : (v.targetId ?? "");
      out[p.key] = {
        field: fieldKey(m.sourceKind as any, m.sourceRef), lineRule: m.lineRule, mode: m.mode, picks,
      };
    } else if (d.suggested[p.key]) {
      out[p.key] = { ...defaultPoint(), field: d.suggested[p.key]! };
    }
  }
  return out;
}

/** The discovered fields, plus any saved field QuickBooks no longer shows in recent invoices. */
function fieldsFor(cfg: Config, d: Discover): DiscoveredField[] {
  const fields = [...d.fields];
  for (const m of cfg.mappings) {
    const key = fieldKey(m.sourceKind as any, m.sourceRef);
    if (fields.some((f) => f.key === key)) continue;
    const parsed = parseFieldKey(key);
    if (!parsed) continue;
    const vals = cfg.values.filter((v) => v.dataPoint === m.dataPoint && !v.skipped)
      .map((v) => ({ value: v.sourceValue, count: 0 }));
    fields.push({
      key, kind: parsed.kind, ref: parsed.ref ?? null, label: m.sourceLabel || key,
      level: parsed.kind === "qbo_class" ? "line" : "invoice", invoices: 0, distinct: vals.length, values: vals,
    });
  }
  return fields;
}

export function DataPointsDrawer({ onClose }: { onClose: () => void }) {
  const [cfg, setCfg] = useState<Config | null>(null);
  const [disc, setDisc] = useState<Discover | null>(null);
  const [state, setState] = useState<Record<DataPointKey, PointState> | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [result, setResult] = useState<SaveResult | null>(null);
  const [bf, setBf] = useState<Settings | null>(null);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const [c, d] = await Promise.all([
          fetch("/api/data-points").then(async (r) => ({ ok: r.ok, body: await r.json() })),
          fetch("/api/data-points/discover", { method: "POST" }).then(async (r) => ({ ok: r.ok, body: await r.json() })),
        ]);
        if (!alive) return;
        if (!c.ok) throw new Error(c.body?.error || "Could not load data points.");
        if (!d.ok) throw new Error(d.body?.error || "Could not read invoices from QuickBooks.");
        setCfg(c.body); setDisc(d.body); setBf(c.body.settings);
        setState(initialState(c.body, d.body));
      } catch (e: any) {
        if (alive) setLoadErr(e?.message || "Could not load data points.");
      }
    })();
    return () => { alive = false; };
  }, []);

  // While the background read runs, poll its progress.
  const running = bf?.backfillStatus === "running";
  useEffect(() => {
    if (!running) return;
    const id = setInterval(async () => {
      try {
        const r = await fetch("/api/data-points");
        if (r.ok) setBf((await r.json()).settings);
      } catch { /* the next tick tries again */ }
    }, 3000);
    return () => clearInterval(id);
  }, [running]);

  const fields = useMemo(() => (cfg && disc ? fieldsFor(cfg, disc) : []), [cfg, disc]);

  const savedMaps = useMemo(() => {
    const m = new Map<DataPointKey, Map<string, SavedValue>>();
    for (const v of cfg?.values ?? []) {
      if (!m.has(v.dataPoint)) m.set(v.dataPoint, new Map());
      m.get(v.dataPoint)!.set(v.valueKey, v);
    }
    return m;
  }, [cfg]);

  const patch = useCallback((p: DataPointKey, next: Partial<PointState>) => {
    setState((s) => (s ? { ...s, [p]: { ...s[p], ...next } } : s));
    setErr(null);
  }, []);

  /** What a value currently resolves to on screen, and why. */
  function effective(p: DataPointKey, value: string): { target: string; how: "picked" | "saved" | "exact" | "suggested" | "none" } {
    const k = normName(value);
    const pick = state?.[p].picks[k];
    if (pick === SKIP) return { target: SKIP, how: "picked" };
    if (pick) return { target: pick, how: "picked" };
    if (pick === "") return { target: "", how: "none" };
    const saved = savedMaps.get(p)?.get(k);
    if (saved) return { target: saved.skipped ? SKIP : (saved.targetId ?? ""), how: "saved" };
    const m = suggestMatch(value, cfg!.targets[p]);
    if (m.how === "exact" && m.id) return { target: m.id, how: "exact" };
    if (m.how === "suggested" && m.id) return { target: m.id, how: "suggested" };
    return { target: "", how: "none" };
  }

  function counts(p: DataPointKey, f: DiscoveredField | undefined) {
    let assigned = 0, need = 0, skipped = 0;
    for (const v of f?.values ?? []) {
      const e = effective(p, v.value);
      if (e.target === SKIP) skipped += v.count; else if (e.target) assigned += v.count; else need += v.count;
    }
    return { assigned, need, skipped };
  }

  async function save() {
    if (!cfg || !state) return;
    const mappings: any[] = [];
    for (const p of POINTS) {
      const st = state[p.key];
      if (st.field === "none") continue;
      const f = fields.find((x) => x.key === st.field);
      const src = parseFieldKey(st.field);
      if (!f || !src) { setErr(`Choose a source for ${p.name.toLowerCase()}, or keep it manual.`); return; }
      if (!isListLike(f) && f.invoices > 0) {
        setErr(`${f.label} has ${f.distinct} different values, which looks like free text. Pick another source for ${p.name.toLowerCase()}.`);
        return;
      }
      const values = f.values.flatMap((v) => {
        const e = effective(p.key, v.value);
        if (e.target === SKIP) return [{ value: v.value, targetId: null, skipped: true }];
        if (e.target) return [{ value: v.value, targetId: e.target, skipped: false }];
        return [];
      });
      mappings.push({
        dataPoint: p.key, sourceKind: src.kind, sourceRef: src.ref ?? null, sourceLabel: f.label,
        lineRule: st.lineRule, mode: st.mode, values,
      });
    }
    setSaving(true); setErr(null);
    try {
      const r = await fetch("/api/data-points", {
        method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ mappings }),
      });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) { setErr(body?.error || "Could not save."); return; }
      setResult(body);
      if (body.backfill === "started" || body.backfill === "running") {
        setBf({ backfillStatus: "running", backfillDone: 0, backfillError: null });
      }
    } catch {
      setErr("Network error. Please try again.");
    } finally {
      setSaving(false);
    }
  }

  async function reread() {
    setErr(null);
    const r = await fetch("/api/data-points/backfill", { method: "POST" });
    const body = await r.json().catch(() => ({}));
    if (!r.ok) { setErr(body?.error || "Could not start."); return; }
    setBf({ backfillStatus: "running", backfillDone: 0, backfillError: null });
  }

  const doneMsg = result ? messageFor(result) : undefined;

  return (
    <Drawer
      title="Data points" size="xl" onClose={onClose}
      subtitle="Where Rep and Region live in QuickBooks"
      footer={
        <DrawerFooter
          saving={saving} onClose={onClose} onSave={save} saveLabel="Save and apply"
          saveDisabled={!state} err={err} pendingMsg={doneMsg}
        />
      }
    >
      {loadErr ? (
        <p className="text-[13px] text-rose-400">{loadErr}</p>
      ) : !cfg || !disc || !state ? (
        <div className="flex items-center gap-2 text-[13px] text-stone-400">
          <Loader size={14} className="animate-spin" /> Reading your recent QuickBooks invoices…
        </div>
      ) : (
        <div className="space-y-6">
          <p className="text-[13px] leading-relaxed text-stone-400">
            Tell Ledger where your books record each of these, and which of your reps and regions each value means.
            Nothing is created or renamed here, so every rep keeps the same login. Based on your latest {disc.sampleSize} invoices.
          </p>

          <ReadStatus bf={bf} onReread={reread} />

          {POINTS.map((p) => (
            <PointCard
              key={p.key} point={p} fields={fields} st={state[p.key]} targets={cfg.targets[p.key]}
              classNote={disc.classesInCompany > 0 && !fields.some((f) => f.kind === "qbo_class")
                ? `QuickBooks has ${disc.classesInCompany} classes, but none appear on your latest ${disc.sampleSize} invoices, so Class cannot be offered. If your regions are in Class, they may be recorded on other transactions or only on older invoices.`
                : null}
              counts={counts(p.key, fields.find((f) => f.key === state[p.key].field))}
              effective={(v) => effective(p.key, v)}
              onPatch={(n) => patch(p.key, n)}
              onPick={(value, target) => patch(p.key, { picks: { ...state[p.key].picks, [normName(value)]: target } })}
            />
          ))}
        </div>
      )}
    </Drawer>
  );
}

function messageFor(r: SaveResult): string {
  if (r.backfill === "none") return "Saved. Rep and Region are back to manual.";
  if (r.backfill === "started" || r.backfill === "running") {
    return "Saved. Ledger is reading your open invoices from QuickBooks in the background and will assign reps and regions as it finishes.";
  }
  const u = r.summary?.updated;
  const n = (u?.customers ?? 0) + (u?.projects ?? 0);
  const tail = r.summary && r.summary.conflictedTotal > 0 ? ` ${r.summary.conflictedTotal} have invoices that disagree, so the most common value was used.` : "";
  return `Saved. ${n} customers and projects were updated.${tail}`;
}

function ReadStatus({ bf, onReread }: { bf: Settings | null; onReread: () => void }) {
  const status = bf?.backfillStatus ?? "idle";
  if (status === "running") {
    return (
      <div className="flex items-center gap-2 rounded-lg bg-stone-950 border border-stone-800 px-3 py-2.5 text-[12px] text-stone-300">
        <Loader size={13} className="animate-spin" />
        Reading open invoices from QuickBooks… {bf?.backfillDone ?? 0} so far. You can close this; it keeps going.
      </div>
    );
  }
  if (status === "error") {
    return (
      <div className="flex items-center justify-between gap-3 rounded-lg bg-stone-950 border border-rose-500/30 px-3 py-2.5 text-[12px] text-rose-400">
        <span>Reading invoices from QuickBooks failed: {bf?.backfillError || "unknown error"}.</span>
        <button onClick={onReread} className="shrink-0 font-semibold text-stone-200 hover:text-white">Try again</button>
      </div>
    );
  }
  if (status === "done") {
    return (
      <div className="flex items-center justify-between gap-3 text-[12px] text-stone-500">
        <span>Open invoices were read from QuickBooks ({bf?.backfillDone ?? 0}). New and changed invoices update on every sync.</span>
        <button onClick={onReread} className="shrink-0 inline-flex items-center gap-1 text-stone-400 hover:text-stone-200">
          <RefreshCw size={12} /> Re-read
        </button>
      </div>
    );
  }
  return null;
}

function PointCard({ point, fields, st, targets, counts, effective, onPatch, onPick, classNote }: {
  point: (typeof POINTS)[number];
  classNote: string | null;
  fields: DiscoveredField[];
  st: PointState;
  targets: Target[];
  counts: { assigned: number; need: number; skipped: number };
  effective: (value: string) => { target: string; how: "picked" | "saved" | "exact" | "suggested" | "none" };
  onPatch: (n: Partial<PointState>) => void;
  onPick: (value: string, target: string) => void;
}) {
  const f = fields.find((x) => x.key === st.field);
  const freeText = !!f && f.invoices > 0 && !isListLike(f);
  const total = counts.assigned + counts.need + counts.skipped;
  const id = `dp-${point.key}`;

  return (
    <section className="rounded-lg border border-stone-800">
      <div className="px-4 py-3 border-b border-stone-800">
        <h3 className="text-[15px] font-semibold text-stone-100">{point.name}</h3>
        <p className="text-[12px] text-stone-500">{point.hint}</p>
      </div>

      <div className="px-4 py-3 grid gap-3">
        <Row label="Read it from" htmlFor={`${id}-field`}>
          <SelectField inset id={`${id}-field`} value={st.field} onChange={(e) => onPatch({ field: e.target.value })}>
            <option value="none">Keep manual (do not map)</option>
            {fields.map((x) => (
              <option key={x.key} value={x.key} disabled={x.invoices > 0 && !isListLike(x) && x.key !== st.field}>
                {x.label} ({x.invoices > 0 ? `${x.invoices} invoices` : "saved"}{x.invoices > 0 && !isListLike(x) ? ", free text" : ""})
              </option>
            ))}
          </SelectField>
        </Row>

        {classNote && <p className="text-[12px] leading-snug text-amber-400">{classNote}</p>}

        {f && f.level === "line" && (
          <Row label="If lines differ" htmlFor={`${id}-rule`}>
            <SelectField inset id={`${id}-rule`} value={st.lineRule} onChange={(e) => onPatch({ lineRule: e.target.value as LineRule })}>
              <option value="largest">Largest line wins</option>
              <option value="first">First line wins</option>
              <option value="flag">Do not assign, flag it</option>
            </SelectField>
          </Row>
        )}

        {f && (
          <Row label="When it is set" htmlFor={`${id}-mode`}>
            <SelectField inset id={`${id}-mode`} value={st.mode} onChange={(e) => onPatch({ mode: e.target.value as ApplyMode })}>
              <option value="fill_blanks">Fill blanks only. Keep what is already set</option>
              <option value="overwrite">QuickBooks wins. Replace what is set on every sync</option>
            </SelectField>
          </Row>
        )}
      </div>

      {!f ? (
        <p className="px-4 pb-4 text-[12px] text-stone-500">
          Staying manual. {point.name} keeps working exactly as it does today.
        </p>
      ) : freeText ? (
        <p className="px-4 pb-4 text-[12px] text-amber-400">
          {f.label} has {f.distinct} different values (a list is up to {MAX_LIST_VALUES}). This looks like free text, so it cannot be matched. Pick another source.
        </p>
      ) : (
        <div className="px-4 pb-4">
          <div className="flex h-2 overflow-hidden rounded-full bg-stone-800" aria-hidden="true">
            <i className="block h-full bg-emerald-500" style={{ width: pct(counts.assigned, total) }} />
            <i className="block h-full bg-amber-500" style={{ width: pct(counts.need, total) }} />
            <i className="block h-full bg-stone-500" style={{ width: pct(counts.skipped, total) }} />
          </div>
          <p className="mt-1.5 mb-3 text-[11px] text-stone-500">
            {counts.assigned} assigned · {counts.need} still to match · {counts.skipped} left unassigned (of {total} invoices with a value)
          </p>
          <table className="w-full text-[13px]">
            <thead>
              <tr className={tableHead}>
                <th className="py-1.5 pr-2">In QuickBooks</th>
                <th className="py-1.5 pr-2 text-right">Invoices</th>
                <th className="py-1.5 pr-2 w-[44%]">Matches {point.noun}</th>
                <th className="py-1.5">Status</th>
              </tr>
            </thead>
            <tbody>
              {f.values.map((v) => {
                const e = effective(v.value);
                return (
                  <tr key={v.value} className="border-t border-stone-800 align-middle">
                    <td className="py-1.5 pr-2 text-stone-200">{v.value}</td>
                    <td className="py-1.5 pr-2 text-right text-stone-400">{v.count || ""}</td>
                    <td className="py-1.5 pr-2">
                      <SelectField inset aria-label={`Match ${v.value}`} value={e.target} onChange={(ev) => onPick(v.value, ev.target.value)}>
                        <option value="">Choose…</option>
                        {targets.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                        <option value={SKIP}>Leave unassigned</option>
                      </SelectField>
                    </td>
                    <td className="py-1.5"><Chip how={e.how} target={e.target} /></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {targets.length === 0 && (
            <p className="mt-2 text-[12px] text-amber-400">You have no {point.noun}s in Ledger yet. Add them first, then match here.</p>
          )}
        </div>
      )}
    </section>
  );
}

function Row({ label, htmlFor, children }: { label: string; htmlFor: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[120px_1fr] items-center gap-3">
      <label htmlFor={htmlFor} className="text-[12px] font-medium text-stone-300">{label}</label>
      {children}
    </div>
  );
}

function Chip({ how, target }: { how: "picked" | "saved" | "exact" | "suggested" | "none"; target: string }) {
  const [text, cls] =
    target === SKIP ? ["Unassigned", "bg-stone-800 text-stone-400"]
    : !target ? ["Needs matching", "bg-amber-500/10 text-amber-400"]
    : how === "suggested" ? ["Suggested", "bg-sky-500/10 text-sky-400"]
    : how === "exact" ? ["Matched by name", "bg-emerald-500/10 text-emerald-400"]
    : ["Matched", "bg-emerald-500/10 text-emerald-400"];
  return <span className={`inline-block whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium ${cls}`}>{text}</span>;
}

function pct(n: number, total: number): string {
  return total ? `${(n / total) * 100}%` : "0%";
}
