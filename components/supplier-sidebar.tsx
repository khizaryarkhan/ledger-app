"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { ArrowDownAZ, ArrowUpAZ, Search } from "lucide-react";
import { fmt } from "@/lib/format";

type Row = { id: string; name: string; currency: string; totalOutstanding: number };
type SortId = "name-asc" | "name-desc" | "balance";

/** QBO-style supplier list down the left of a supplier page: filter by name,
 *  sort, and each supplier's open balance. Selecting one opens its page. */
export function SupplierSidebar({ currentId }: { currentId: string }) {
  const [rows, setRows] = useState<Row[]>([]);
  const [q, setQ] = useState("");
  const [sort, setSort] = useState<SortId>("name-asc");
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    fetch("/api/payables/suppliers")
      .then((r) => (r.ok ? r.json() : []))
      .then((data) => setRows(Array.isArray(data) ? data : data?.suppliers ?? []))
      .finally(() => setLoading(false));
  }, []);

  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const list = needle ? rows.filter((r) => r.name.toLowerCase().includes(needle)) : [...rows];
    if (sort === "balance") return list.sort((a, b) => Number(b.totalOutstanding) - Number(a.totalOutstanding));
    list.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base", numeric: true }));
    return sort === "name-desc" ? list.reverse() : list;
  }, [rows, q, sort]);

  const nextSort: SortId = sort === "name-asc" ? "name-desc" : sort === "name-desc" ? "balance" : "name-asc";
  const sortLabel = sort === "balance" ? "Sort by balance" : sort === "name-desc" ? "Sort by name (Z–A)" : "Sort by name";

  return (
    <aside className="w-60 shrink-0 hidden lg:flex flex-col rounded-lg border border-stone-800 bg-stone-900 max-h-[calc(100vh-120px)] sticky top-4">
      <div className="p-3 space-y-2 border-b border-stone-800">
        <div className="relative">
          <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-stone-500" />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Filter by name"
            aria-label="Filter suppliers by name"
            className="w-full h-8 pl-8 pr-2 text-[12px] rounded-md border border-stone-700 bg-stone-800/60 text-stone-200 placeholder-stone-500 focus:border-primary focus:outline-none"
          />
        </div>
        <button
          onClick={() => setSort(nextSort)}
          className="w-full h-8 flex items-center justify-between px-2.5 text-[12px] rounded-md ring-1 ring-stone-700 bg-stone-800 text-stone-300 hover:text-stone-100"
        >
          {sortLabel}
          {sort === "name-desc" ? <ArrowUpAZ size={13} /> : <ArrowDownAZ size={13} />}
        </button>
      </div>
      <div className="overflow-y-auto flex-1">
        {loading && <div className="px-3 py-4 text-[12px] text-stone-500">Loading…</div>}
        {!loading && shown.length === 0 && <div className="px-3 py-4 text-[12px] text-stone-500">No suppliers to view</div>}
        {shown.map((s) => (
          <Link
            key={s.id}
            href={`/payables/suppliers/${s.id}`}
            aria-current={s.id === currentId ? "page" : undefined}
            className={`block px-3 py-2 border-b border-stone-800/60 ${s.id === currentId ? "bg-stone-700/60" : "hover:bg-stone-800/50"}`}
          >
            <div className="text-[13px] text-stone-100 truncate">{s.name}</div>
            <div className="text-[12px] text-stone-400 tabular-nums">{fmt.money(Number(s.totalOutstanding) || 0, s.currency || "EUR")}</div>
          </Link>
        ))}
      </div>
    </aside>
  );
}
