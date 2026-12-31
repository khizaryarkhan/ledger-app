"use client";

/**
 * "Customer" on a dye house form, with a way to add one that is not on the list yet. The new one opens in the same drawer as on the Customers
 * page and is then chosen, so nobody has to leave a half-filled form.
 */

import { useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { CREATE_NEW, CreateNewDrawer, createNewLabel } from "@/components/create-new";
import { useOptionalData } from "@/components/data-provider";
import { Field, SelectField } from "@/components/form-kit";
import { useJob } from "@/components/use-job";
import { useTheme } from "@/components/theme-provider";

export type CustomerPick = { id: string; name: string };
type Props = {
  parties: CustomerPick[]; value: string; onChange: (id: string) => void;
  /** Put the new customer on the form's own list. It is chosen right after. */
  onAdded: (p: CustomerPick) => void;
  empty?: string; required?: boolean; disabled?: boolean; hint?: ReactNode; className?: string;
};
export const withCustomer = <T extends CustomerPick>(list: T[], p: T): T[] => [...list.filter(x => x.id !== p.id), p].sort((a, b) => a.name.localeCompare(b.name));

export function CustomerField({ parties, value, onChange, onAdded, empty = "Choose…", required, disabled, hint, className }: Props) {
  const { may } = useJob(), refresh = useOptionalData()?.refresh;
  const { resolved } = useTheme();
  const [adding, setAdding] = useState(false);
  const canAdd = !disabled && may("customer");
  const link = canAdd && <button type="button" className="text-[12px] text-sky-400 hover:underline" onClick={() => setAdding(true)}>New customer</button>;
  return (
    <>
      <Field label="Customer" required={required} className={className} hint={link || hint ? <>{link}{link && hint ? <span> · {hint}</span> : hint}</> : undefined}>
        <SelectField inset value={value} disabled={disabled} onChange={e => (e.target.value === CREATE_NEW ? setAdding(true) : onChange(e.target.value))}>
          <option value="">{empty}</option>
          {parties.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
          {canAdd && <option value={CREATE_NEW}>{createNewLabel("customer")}</option>}
        </SelectField>
      </Field>
      {/* Drawn outside the form, and its clicks kept from it: a click beside a drawer closes it, and must close only this one. */}
      {adding && createPortal(
        <div data-theme={resolved} onMouseDown={e => e.stopPropagation()} onClick={e => e.stopPropagation()} onKeyDown={e => e.stopPropagation()}>
          <CreateNewDrawer kind="customer" onClose={() => setAdding(false)} onCreated={row => { onAdded({ id: row.id, name: row.name }); onChange(row.id); void refresh?.(); }} />
        </div>, document.body)}
    </>
  );
}
