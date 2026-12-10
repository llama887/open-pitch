import { BOT_BY_ID } from "../../sim/bots";
import { fmtClock } from "../../lib/site";

interface Props {
  a: string;
  b: string;
  score: [number, number];
  tick: number;
  maxTicks?: number;
  status: "live" | "paused" | "ft" | "replay";
  winner?: 0 | 1 | -1;
  /** Override names (e.g. "You + Zonal"). */
  nameA?: string;
  nameB?: string;
}

export function Scoreboard({ a, b, score, tick, maxTicks = 3000, status, winner = -1, nameA, nameB }: Props) {
  const A = nameA ?? BOT_BY_ID[a]?.name ?? a;
  const B = nameB ?? BOT_BY_ID[b]?.name ?? b;
  const statusEl =
    status === "live" ? (
      <span className="inline-flex items-center gap-1.5 text-[0.68rem] font-semibold uppercase tracking-[0.14em] text-red">
        <span className="relative flex h-1.5 w-1.5">
          <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-red opacity-70" />
          <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-red" />
        </span>
        Live
      </span>
    ) : (
      <span className="text-[0.68rem] font-semibold uppercase tracking-[0.14em] text-subtle">
        {status === "ft" ? "Full time" : status === "paused" ? "Paused" : "Replay"}
      </span>
    );
  return (
    <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2 px-3 py-2.5 sm:gap-4 sm:px-4">
      <p className="sr-only" aria-live="polite">{`${A} ${score[0]}, ${B} ${score[1]}${status === "ft" ? ", full time" : ""}`}</p>
      <div className="flex min-w-0 items-center gap-2">
        <span className="h-6 w-1.5 shrink-0 rounded-full bg-[#e5484d]" aria-hidden="true" />
        <span className={`truncate text-sm font-semibold sm:text-base ${winner === 1 ? "text-muted" : ""}`} title={A}>{A}</span>
      </div>
      <div className="flex flex-col items-center">
        <div className="h-display tabular flex items-baseline gap-2 text-[1.9rem] leading-none sm:text-[2.2rem]" aria-label={`Score ${score[0]} to ${score[1]}`}>
          <span>{score[0]}</span>
          <span className="text-subtle text-xl">–</span>
          <span>{score[1]}</span>
        </div>
        <div className="mt-1 flex items-center gap-2">
          {statusEl}
          <span className="font-mono text-[0.7rem] tabular text-subtle">{fmtClock(tick)} / {fmtClock(maxTicks)}</span>
        </div>
      </div>
      <div className="flex min-w-0 items-center justify-end gap-2">
        <span className={`truncate text-right text-sm font-semibold sm:text-base ${winner === 0 ? "text-muted" : ""}`} title={B}>{B}</span>
        <span className="h-6 w-1.5 shrink-0 rounded-full bg-[#22c7c9]" aria-hidden="true" />
      </div>
    </div>
  );
}
