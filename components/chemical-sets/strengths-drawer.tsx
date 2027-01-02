"use client";

/** The solution of each dye, opened from a lab dip. */

import { Button } from "@/components/ui";
import { Drawer } from "@/components/form-kit";
import { Strengths } from "@/components/chemical-sets/strengths";

export function StrengthsDrawer({ onClose, onSaved }: { onClose: () => void; onSaved: (id: string, pct: number) => void }) {
  return (
    <Drawer title="Solution of each dye" size="lg" onClose={onClose} subtitle="How strong the lab makes up each bottle. 1% is 1 g of dye in 100 ml of water."
      footer={<div className="flex justify-end"><Button onClick={onClose}>Done</Button></div>}>
      <Strengths onSaved={onSaved} />
    </Drawer>
  );
}
