import { formatDateShort } from "@/lib/format";
import { fabricLines, resultTable } from "@/lib/dyeing/samples";
import { resultLines } from "@/lib/dyeing/sample-request";
import type { TestRow } from "@/lib/dyeing/samples-server";

/** Every result in one place: what was found, by whom and when, and what the customer asked for that is still to do. */
export function ResultsTable({ asked, tests, live }: { asked: string[] | null; tests: TestRow[]; /** The sample is open, so what is missing can still be done. */ live: boolean }) {
  return (
    <div className="overflow-x-auto rounded-lg border border-stone-800">
      <table className="w-full text-[13px]">
        <thead><tr className="border-b border-stone-800 text-left text-[12px] text-stone-400">{["Test", "Result", "Tested"].map(h => <th key={h} className="px-3 py-2 font-medium">{h}</th>)}</tr></thead>
        <tbody className="divide-y divide-stone-800">
          {resultTable(asked, tests).map(r => (
            <tr key={r.key} className="align-top">
              <th scope="row" className="px-3 py-2 text-left font-medium text-stone-200">{r.label}</th>
              <td className="px-3 py-2">
                {r.value ? <span className="font-semibold text-stone-100">{r.value}</span> : <span className={live ? "text-amber-400" : "text-stone-400"}>{live ? "To do" : "Not done"}</span>}
                {r.left && <span className={`block text-[12px] ${live ? "text-amber-400" : "text-stone-400"}`}>{r.left}: {live ? "to do" : "not done"}</span>}
              </td>
              <td className="px-3 py-2 text-stone-300">{r.by.map(b => <span key={`${b.testDate}${b.testedBy}`} className="block">{b.testedBy ? `${b.testedBy}, ` : ""}<span className="whitespace-nowrap">{formatDateShort(b.testDate)}</span></span>)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Every fabric test, newest first. What the fabric was taken for before is always said when a test changed it. */
export function TestHistory({ tests }: { tests: TestRow[] }) {
  return (
    <ul className="divide-y divide-stone-800 rounded-lg border border-stone-800 text-[13px]">
      {tests.map(x => (
        <li key={x.id} className="px-3 py-2">
          <p className="text-stone-100 font-semibold">{x.fabric || "Fabric not known yet"}</p>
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
