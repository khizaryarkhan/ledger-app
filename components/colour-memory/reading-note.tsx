/** What a colour file says, in words, and whether it looks like the colour it was given for. */

import { AlertTriangle } from "lucide-react";
import { ShadeDot } from "@/components/shade-name";
import { unlikeColour, type suggestFrom } from "@/lib/dyeing/colour-reading";

type Read = Pick<ReturnType<typeof suggestFrom>, "colour" | "depth">;

export function ReadingNote({ name, read, wanted }: { name: string; read: Read; wanted?: { name: string; colour?: string | null } | null }) {
  const unlike = !!wanted && unlikeColour(wanted.colour, read.colour);
  return (
    <div className="space-y-2">
      <p className="flex items-start gap-2 text-[13px] text-stone-100">
        <span className="mt-0.5"><ShadeDot colour={read.colour} depth={read.depth} size={16} /></span>
        <span className="min-w-0 break-words">The file is for <b className="font-semibold">{name}</b>, and it measures as {read.depth} {read.colour}.</span>
      </p>
      {unlike && (
        <p role="alert" className="flex items-start gap-2 rounded-md px-3 py-2 text-[13px] text-amber-400 ring-1 ring-amber-500">
          <AlertTriangle size={15} className="mt-0.5 shrink-0" aria-hidden />
          <span>This looks like the wrong file. {wanted!.name} is {wanted!.colour}, but this file is {read.colour}.</span>
        </p>
      )}
    </div>
  );
}
