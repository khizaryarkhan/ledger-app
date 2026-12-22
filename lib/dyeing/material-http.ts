/** A material outcome as a response: a refusal carries the record to use, or the look-alikes to confirm past. */
import { NextResponse } from "next/server";
import { ok } from "@/lib/api";
import type { Outcome } from "./material-spec-server";

export function outcomeResponse(r: Outcome) {
  if (r.ok === false) return NextResponse.json({ error: r.error, existing: r.existing, similar: r.similar }, { status: r.status });
  return ok({ id: r.id, name: r.name, code: r.code, notices: r.notices });
}
