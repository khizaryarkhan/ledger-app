/** How much is done, as a ring with the figure inside. */
export function Ring({ done, of, size = 64 }: { done: number; of: number; size?: number }) {
  const r = (size - 8) / 2, round = 2 * Math.PI * r, share = of ? done / of : 0;
  return (
    <span className="relative inline-flex shrink-0 items-center justify-center" style={{ width: size, height: size }} role="img" aria-label={`${done} of ${of} done`}>
      <svg width={size} height={size} className="-rotate-90" aria-hidden>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" strokeWidth={6} className="stroke-stone-800" />
        {share > 0 && <circle cx={size / 2} cy={size / 2} r={r} fill="none" strokeWidth={6} strokeLinecap="round" strokeDasharray={round} strokeDashoffset={round * (1 - share)} className="stroke-emerald-500" />}
      </svg>
      <span className="absolute text-[13px] font-semibold tabular-nums text-stone-100">{done}/{of}</span>
    </span>
  );
}
