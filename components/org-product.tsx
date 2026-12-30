"use client";

/** The Product choice in the admin portal (lib/org-product.ts): two cards, and the small label shown in lists. */
import { Droplets } from "lucide-react";
import { ORG_PRODUCTS, PRODUCT_LABEL, type OrgProduct } from "@/lib/org-product";

const ABOUT: Record<OrgProduct, string> = {
  standard: "The modules you tick, one by one.",
  dyeing: "Everything a dye house needs in one package, shown as its own product: Dyeing, Manufacturing, Accounting, invoices and bills.",
};

export function ProductChoice({ value, onChange, disabled }: {
  value: OrgProduct; onChange: (p: OrgProduct) => void; disabled?: boolean;
}) {
  return (
    <div role="group" aria-label="Product" className="grid sm:grid-cols-2 gap-2.5">
      {ORG_PRODUCTS.map((p) => (
        <button key={p} type="button" aria-pressed={value === p} disabled={disabled}
          onClick={() => { if (value !== p) onChange(p); }}
          className={`text-left rounded-lg border p-3 disabled:opacity-60 ${value === p
            ? "border-emerald-500/60 bg-emerald-500/10" : "border-stone-800 bg-stone-900/50 hover:border-stone-600"}`}>
          <span className="block text-[13px] font-medium text-stone-100">{PRODUCT_LABEL[p]}</span>
          <span className="block text-[11px] text-stone-400 leading-snug mt-0.5">{ABOUT[p]}</span>
        </button>
      ))}
    </div>
  );
}

export function SuiteLabel() {
  return (
    <span className="inline-flex items-center gap-1 text-[11px] px-1.5 py-0.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 text-emerald-300 font-medium whitespace-nowrap">
      <Droplets size={9} /> {PRODUCT_LABEL.dyeing}
    </span>
  );
}
