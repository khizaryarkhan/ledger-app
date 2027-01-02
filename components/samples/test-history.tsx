import { formatDateShort } from "@/lib/format";
import { fabricLines } from "@/lib/dyeing/samples";
import { resultLines } from "@/lib/dyeing/sample-request";
import type { TestRow } from "@/lib/dyeing/samples-server";

/** Every fabric test, newest first. What the fabric was taken for before is always said when a test changed it. */
export function TestHistory({ tests }: { tests: TestRow[] }) {
  return (
    <ul className="divide-y divide-stone-800 rounded-lg border border-stone-800 text-[13px]">
      {tests.map(x => (
        <li key={x.id} className="px-3 py-2">
          <p className="text-stone-100 font-semibold">{x.fabric}</p>
          <dl className="my-1.5 grid grid-cols-2 sm:grid-cols-3 gap-x-4 gap-y-2">
            {[...fabricLines(x.figures), ...resultLines(x.figures)].map(l => <div key={l.label} className="min-w-0"><dt className="text-[12px] text-stone-400">{l.label}</dt><dd className="break-words text-stone-100">{l.value}</dd></div>)}
          </dl>
          <p className="text-[12px] text-stone-400">
            {[formatDateShort(x.testDate), x.testedBy, x.method, x.before ? `was recorded as ${x.before}` : ""].filter(Boolean).join(" · ")}
          </p>
          {x.note && <p className="text-[12px] text-stone-400">{x.note}</p>}
        </li>
      ))}
    </ul>
  );
}
