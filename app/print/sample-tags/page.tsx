"use client";

/** The tags of several samples, one label each: /print/sample-tags?ids=a,b,c */

import { useEffect, useState } from "react";
import { SampleTags } from "@/components/samples/tag";

/** More than a roll's worth at once is most likely a slip. */
const MOST = 100;

export default function SampleTagsPage() {
  const [ids, setIds] = useState<string[] | null>(null);
  useEffect(() => setIds((new URLSearchParams(window.location.search).get("ids") ?? "").split(",").filter(Boolean)), []);
  return ids ? <SampleTags ids={ids.slice(0, MOST)} note={ids.length > MOST ? `Only the first ${MOST} of ${ids.length}: print the others next.` : undefined} /> : null;
}
