"use client";

import { useParams } from "next/navigation";
import { SampleTags } from "@/components/samples/tag";

export default function SampleTag() {
  return <SampleTags ids={[String(useParams().id || "")]} />;
}
