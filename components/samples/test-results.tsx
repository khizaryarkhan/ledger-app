"use client";

/** The laboratory tests of a fabric, one row each: what the customer asked for is there already, and any other is added from the list. */

import { X } from "lucide-react";
import { SelectField, controlInset, t } from "@/components/form-kit";
import { RESULT_PARTS, SAMPLE_TESTS, gradesOf } from "@/lib/dyeing/sample-request";

type Values = Record<string, string>;

export function TestResults({ shown, asked, before, values, onValues, onShown }: {
  /** Keys of the tests on screen, in the order of the list. */ shown: string[]; asked: string[];
  /** What an earlier test already found, in words, by test. */ before: Record<string, string>;
  values: Values; onValues: (v: Values) => void; onShown: (keys: string[]) => void;
}) {
  const tests = SAMPLE_TESTS.filter(x => x.metrics.length), rows = tests.filter(x => shown.includes(x.key)), rest = tests.filter(x => !shown.includes(x.key));
  const put = (key: string, v: string) => onValues({ ...values, [key]: v });
  function drop(key: string) {
    const gone = tests.find(x => x.key === key)!.metrics.map(m => m.key);
    onValues(Object.fromEntries(Object.entries(values).filter(([k]) => !gone.includes(k)))); onShown(shown.filter(k => k !== key));
  }
  return (
    <div className="space-y-3">
      {rows.length > 0 && (
        <ul className="divide-y divide-stone-800">
          {rows.map(test => (
            <li key={test.key} className="grid gap-x-4 gap-y-2 py-3 first:pt-0 sm:grid-cols-[minmax(0,12rem)_1fr_2rem]">
              <div>
                <p className={t.bodyStrong}>{test.label}</p>
                {asked.includes(test.key) && <p className="text-[12px] text-sky-400">The customer asked for it</p>}
                {before[test.key] && <p className="text-[12px] text-stone-400">Found before: {before[test.key]}</p>}
              </div>
              <div className="grid grid-cols-2 gap-3">
                {test.metrics.map(m => {
                  const part = RESULT_PARTS[m.key], grades = gradesOf(m);
                  return (
                    <label key={m.key} className="block">
                      <span className="mb-1 block text-[12px] text-stone-400">{part?.label ?? m.label}</span>
                      {grades
                        ? <SelectField inset aria-label={m.label} value={values[m.key] ?? ""} onChange={e => put(m.key, e.target.value)}><option value="">Not tested</option>{grades.map(g => <option key={g.value} value={g.value}>{g.label}</option>)}</SelectField>
                        : <span className="flex items-center gap-2"><input inputMode="decimal" aria-label={m.label} className={controlInset} value={values[m.key] ?? ""} onChange={e => put(m.key, e.target.value)} />{part?.unit && <span className="text-[13px] text-stone-400">{part.unit}</span>}</span>}
                      {part?.hint && <span className="mt-1 block text-[12px] text-stone-400">{part.hint}</span>}
                    </label>
                  );
                })}
              </div>
              {!asked.includes(test.key) && <button type="button" aria-label={`Remove ${test.label}`} onClick={() => drop(test.key)} className="flex h-9 w-8 items-center justify-center text-stone-400 hover:text-rose-400"><X size={14} /></button>}
            </li>
          ))}
        </ul>
      )}
      {rest.length > 0 && (
        <div className="max-w-xs">
          <SelectField inset aria-label="Add a test" value="" onChange={e => { if (e.target.value) onShown([...shown, e.target.value]); }}>
            <option value="">{rows.length ? "+ Add another test…" : "+ Add a test…"}</option>{rest.map(x => <option key={x.key} value={x.key}>{x.label}</option>)}
          </SelectField>
        </div>
      )}
    </div>
  );
}
