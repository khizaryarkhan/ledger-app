import { formatDateShort } from "@/lib/format";
import { findingsText } from "@/lib/dyeing/samples";
import type { TestRow } from "@/lib/dyeing/samples-server";

/** Every fabric test, newest first. What the fabric was taken for before is always said when a test changed it. */
export function TestHistory({ tests }: { tests: TestRow[] }) {
  return (
    <ul className="divide-y divide-stone-800 rounded-lg border border-stone-800 text-[13px]">
      {tests.map(x => (
        <li key={x.id} className="px-3 py-2">
          <p className="text-stone-100 font-semibold">{x.fabric}</p>
          <p className="text-stone-300">{findingsText(x.figures)}</p>
          <p className="text-[12px] text-stone-400">
            {[formatDateShort(x.testDate), x.testedBy, x.method, x.before ? `was recorded as ${x.before}` : ""].filter(Boolean).join(" · ")}
          </p>
          {x.note && <p className="text-[12px] text-stone-400">{x.note}</p>}
        </li>
      ))}
    </ul>
  );
}
