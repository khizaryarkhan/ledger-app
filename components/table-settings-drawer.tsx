"use client";

import { useState } from "react";
import { ChevronUp, ChevronDown, GripVertical, Plus, SlidersHorizontal, Trash2 } from "lucide-react";
import { Drawer, SelectField, fieldLabel } from "@/components/form-kit";
import {
  ROWS_PER_PAGE_OPTIONS, MAX_SORT_RULES,
  addSortRule, isDefaultSettings, moveItem, removeSortRule, setColumnVisible, setSortBy, setSortDir,
  type SettingsSchema, type TableSettings,
} from "@/lib/table-settings";

/** The "Customize" button that opens the panel. Marks itself when settings differ from the defaults. */
export function CustomizeButton({ onClick, changed }: { onClick: () => void; changed: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex items-center gap-1.5 h-8 px-3 text-[12px] font-medium rounded-md ring-1 transition-colors ${
        changed
          ? "ring-stone-600 bg-stone-700 text-stone-100"
          : "ring-stone-700 bg-stone-800 text-stone-400 hover:text-stone-200"
      }`}
    >
      <SlidersHorizontal size={13} />
      Customize
    </button>
  );
}

const SECTION = "text-[13px] font-semibold text-stone-200";
const ROW_HEIGHT_LABEL = { compact: "Compact", cozy: "Cozy", comfortable: "Comfortable" } as const;

/**
 * Table settings, in the order QBO lays them out: Sort, Rows, Columns. Every
 * change applies at once (the list behind the panel updates as you go) and is
 * remembered, so there is nothing to Save — the footer offers Reset and Done.
 */
export function TableSettingsDrawer({
  schema, settings, onChange, onReset, onClose,
}: {
  schema: SettingsSchema;
  settings: TableSettings;
  onChange: (next: TableSettings) => void;
  onReset: () => void;
  onClose: () => void;
}) {
  const [dragFrom, setDragFrom] = useState<number | null>(null);
  const [dragOver, setDragOver] = useState<number | null>(null);
  const labelOf = (id: string) => schema.columns.find(c => c.id === id)?.label ?? id;

  function dropOn(to: number) {
    if (dragFrom !== null) onChange({ ...settings, columns: moveItem(settings.columns, dragFrom, to) });
    setDragFrom(null);
    setDragOver(null);
  }

  return (
    <Drawer
      title="Table settings"
      onClose={onClose}
      size="md"
      footer={
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={onReset}
            disabled={isDefaultSettings(schema, settings)}
            className="text-[13px] text-stone-400 hover:text-stone-200 disabled:opacity-40 disabled:hover:text-stone-400"
          >
            Reset to defaults
          </button>
          <button onClick={onClose} className="text-[13px] font-semibold bg-stone-800 text-stone-200 rounded-lg px-4 py-2 hover:bg-stone-700">
            Done
          </button>
        </div>
      }
    >
      <div className="space-y-6">
        {/* Sort */}
        <section className="space-y-3">
          <h3 className={SECTION}>Sort</h3>
          {settings.sort.map((rule, i) => (
            <div key={rule.by} className="rounded-lg border border-stone-800 bg-stone-950/40 p-3">
              <div className="flex items-center gap-2">
                <div className="flex-1 space-y-2">
                  <div>
                    <label className={fieldLabel}>{i === 0 ? "Sort by" : "Then by"}</label>
                    <SelectField inset value={rule.by} onChange={e => onChange({ ...settings, sort: setSortBy(settings.sort, i, e.target.value) })}>
                      {schema.sortable.map(id => (
                        <option key={id} value={id} disabled={id !== rule.by && settings.sort.some(r => r.by === id)}>{labelOf(id)}</option>
                      ))}
                    </SelectField>
                  </div>
                  <SelectField inset value={rule.dir} onChange={e => onChange({ ...settings, sort: setSortDir(settings.sort, i, e.target.value as "asc" | "desc") })}>
                    <option value="asc">Ascending</option>
                    <option value="desc">Descending</option>
                  </SelectField>
                </div>
                <button
                  type="button"
                  aria-label="Remove this sort"
                  disabled={settings.sort.length <= 1}
                  onClick={() => onChange({ ...settings, sort: removeSortRule(settings.sort, i) })}
                  className="p-2 text-stone-500 hover:text-stone-200 disabled:opacity-30 disabled:hover:text-stone-500"
                >
                  <Trash2 size={15} />
                </button>
              </div>
            </div>
          ))}
          <button
            type="button"
            onClick={() => onChange({ ...settings, sort: addSortRule(schema, settings.sort) })}
            disabled={settings.sort.length >= MAX_SORT_RULES || settings.sort.length >= schema.sortable.length}
            className="flex items-center gap-1.5 text-[13px] text-stone-300 hover:text-white disabled:opacity-40 disabled:hover:text-stone-300"
          >
            <Plus size={14} /> Add sort
          </button>
        </section>

        {/* Rows */}
        <section className="space-y-3">
          <h3 className={SECTION}>Rows</h3>
          <div>
            <label className={fieldLabel}>Rows per page</label>
            <SelectField inset value={settings.rowsPerPage} onChange={e => onChange({ ...settings, rowsPerPage: Number(e.target.value) })}>
              {ROWS_PER_PAGE_OPTIONS.map(n => <option key={n} value={n}>{n}</option>)}
            </SelectField>
          </div>
          <div>
            <label className={fieldLabel}>Row height</label>
            <SelectField inset value={settings.rowHeight} onChange={e => onChange({ ...settings, rowHeight: e.target.value as TableSettings["rowHeight"] })}>
              {(Object.keys(ROW_HEIGHT_LABEL) as Array<keyof typeof ROW_HEIGHT_LABEL>).map(h => (
                <option key={h} value={h}>{ROW_HEIGHT_LABEL[h]}</option>
              ))}
            </SelectField>
          </div>
          <label className="flex items-center gap-2 text-[13px] text-stone-300 cursor-pointer">
            <input
              type="checkbox"
              checked={settings.altRows}
              onChange={e => onChange({ ...settings, altRows: e.target.checked })}
              className="h-4 w-4 accent-emerald-600"
            />
            Alternate row colour
          </label>
        </section>

        {/* Columns */}
        <section className="space-y-2">
          <h3 className={SECTION}>Columns</h3>
          <p className="text-[12px] text-stone-500">Tick the columns you want to see. Drag to change their order, or use the arrows.</p>
          <ul>
            {settings.columns.map((col, i) => {
              const onlyVisible = col.visible && settings.columns.filter(c => c.visible).length <= 1;
              return (
                <li
                  key={col.id}
                  draggable
                  onDragStart={() => setDragFrom(i)}
                  onDragOver={e => { e.preventDefault(); if (dragOver !== i) setDragOver(i); }}
                  onDrop={e => { e.preventDefault(); dropOn(i); }}
                  onDragEnd={() => { setDragFrom(null); setDragOver(null); }}
                  className={`flex items-center gap-2 rounded-md px-1 py-1.5 ${
                    dragOver === i && dragFrom !== null && dragFrom !== i ? "bg-stone-800 ring-1 ring-stone-600" : "hover:bg-stone-800/60"
                  } ${dragFrom === i ? "opacity-50" : ""}`}
                >
                  <GripVertical size={15} className="text-stone-600 cursor-grab shrink-0" aria-hidden />
                  <label className="flex flex-1 items-center gap-2 text-[13px] text-stone-200 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={col.visible}
                      disabled={onlyVisible}
                      title={onlyVisible ? "At least one column must stay visible" : undefined}
                      onChange={e => onChange({ ...settings, columns: setColumnVisible(settings.columns, col.id, e.target.checked) })}
                      className="h-4 w-4 accent-emerald-600"
                    />
                    {labelOf(col.id)}
                  </label>
                  <button
                    type="button"
                    aria-label={`Move ${labelOf(col.id)} up`}
                    disabled={i === 0}
                    onClick={() => onChange({ ...settings, columns: moveItem(settings.columns, i, i - 1) })}
                    className="p-1 text-stone-500 hover:text-stone-200 disabled:opacity-25 disabled:hover:text-stone-500"
                  >
                    <ChevronUp size={14} />
                  </button>
                  <button
                    type="button"
                    aria-label={`Move ${labelOf(col.id)} down`}
                    disabled={i === settings.columns.length - 1}
                    onClick={() => onChange({ ...settings, columns: moveItem(settings.columns, i, i + 1) })}
                    className="p-1 text-stone-500 hover:text-stone-200 disabled:opacity-25 disabled:hover:text-stone-500"
                  >
                    <ChevronDown size={14} />
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      </div>
    </Drawer>
  );
}
