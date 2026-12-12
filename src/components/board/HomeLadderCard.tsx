import { useEffect, useState } from "react";
import { ArrowRight, Trophy } from "lucide-react";
import type { LiveLeaderboard, TrackId } from "../../../server/types";
import { tracks, TrackIcon } from "../Tracks";

export default function HomeLadderCard({ track }: { track: TrackId }) {
  const [board, setBoard] = useState<LiveLeaderboard | null>(null);
  const meta = tracks[track];
  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/leaderboard?track="+track, {signal:controller.signal})
      .then(r=> r.ok ? r.json() : null).then(setBoard).catch(()=>{});
    return () => controller.abort();
  }, [track]);
  const leader = board?.standings[0];
  return <article className="card flex flex-col p-6">
    <div className="flex items-center justify-between"><TrackIcon id={track}/><span className="chip">{meta.size}</span></div>
    <h3 className="h-display mt-5 text-2xl">{meta.name}</h3>
    <p className="mt-2 mb-6 flex-1 text-[.96rem] leading-relaxed text-muted">{meta.description}</p>
    {leader && <div className="flex items-center gap-2 border-t border-line py-4 text-sm">
      <Trophy size={17} aria-label="Leader" className="shrink-0 text-accent-text"/>
      <strong className="min-w-0 truncate" title={leader.name}>{leader.name.replace(/ \(seed(\d+) · it\d+\)/, " · s$1")}</strong>
      <span className="ml-auto whitespace-nowrap text-xs tabular text-muted">{leader.elo} Elo</span>
    </div>}
    <div className="flex items-center gap-4 text-sm font-bold">
      <a className="flex flex-1 items-center justify-between border-t border-line pt-4 text-cyan hover:underline" href={"/leaderboard/#"+meta.hash}>View standings <ArrowRight size={18}/></a>
      <a className="border-t border-line pt-4 text-muted hover:text-fg" href={"/submit/?track="+track}>Submit ↗</a>
    </div>
  </article>;
}
