"use client";

/** Add many dyes and chemicals at once. Common chemicals are ticked; dyes are typed as named on the drum, because no list could know them. */

import { useEffect, useState } from "react";
import { Drawer, DrawerFooter, Field, Section, controlMultiline } from "@/components/form-kit";
import { COMMON_CHEMICALS, namesFrom } from "@/lib/dyeing/setup";

const key = (s: string) => s.toLowerCase().replace(/\s+/g, "");

export function IngredientsDrawer({ onClose, onDone }: { onClose: () => void; onDone: (message: string) => void }) {
  const [have, setHave] = useState<Set<string> | null>(null);
  const [ticked, setTicked] = useState<string[]>([]);
  const [dyes, setDyes] = useState("");
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    fetch("/api/inventory/items").then(r => (r.ok ? r.json() : Promise.reject())).then(d => setHave(new Set((Array.isArray(d) ? d : []).map((i: { name: string }) => key(i.name)))))
      .catch(() => setErr("Could not read what you already have."));
  }, []);
  const typed = namesFrom(dyes), isHere = (n: string) => !!have?.has(key(n));
  const add = [...typed.map(name => ({ name, category: "Dyes" })), ...ticked.map(name => ({ name, category: "Chemicals" }))].filter((x, i, all) => !isHere(x.name) && all.findIndex(y => key(y.name) === key(x.name)) === i);

  async function save() {
    setSaving(true); setErr(null);
    const done: string[] = [];
    try {
      for (const x of add) {
        const res = await fetch("/api/inventory/items", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...x, productType: "RawMaterial", baseUom: "kg" }) });
        const d = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(`${x.name}: ${d?.error || "could not be saved"}`);
        done.push(x.name);
      }
      onDone(`${done.length} dye${done.length === 1 ? "" : "s"} and chemicals added.`.replace("1 dye and chemicals", "1 item"));
    } catch (e) {
      setHave(h => new Set([...(h ?? []), ...done.map(key)]));   // those saved are not offered again
      setErr(`${e instanceof Error ? e.message : "Could not save."}${done.length ? ` ${done.length} were saved before this.` : ""}`);
    } finally { setSaving(false); }
  }

  return (
    <Drawer title="Add dyes and chemicals" size="xl" onClose={onClose} subtitle="Everything is counted in kg. Stock and prices come in when you receive a purchase."
      footer={<DrawerFooter saving={saving} onClose={onClose} onSave={save} saveLabel={add.length ? `Add ${add.length}` : "Add"} saveDisabled={!add.length || !have} err={err} />}>
      <div className="space-y-6">
        <Section title="Chemicals you use">
          <div className="grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-3">
            {COMMON_CHEMICALS.map(c => (
              <label key={c} className={`flex items-center gap-2 text-[13px] ${isHere(c) ? "text-stone-500" : "cursor-pointer text-stone-200"}`}>
                <input type="checkbox" disabled={isHere(c)} checked={isHere(c) || ticked.includes(c)} onChange={e => setTicked(t => (e.target.checked ? [...t, c] : t.filter(x => x !== c)))} />{c}
              </label>
            ))}
          </div>
        </Section>
        <Field label="Your dyes" hint={typed.length ? `${typed.length} name${typed.length === 1 ? "" : "s"}${typed.some(isHere) ? `. Already there: ${typed.filter(isHere).join(", ")}` : ""}` : "One per line, as written on the drum. You can paste a column from Excel."}>
          <textarea className={`${controlMultiline} min-h-[140px]`} value={dyes} onChange={e => setDyes(e.target.value)} />
        </Field>
      </div>
    </Drawer>
  );
}
