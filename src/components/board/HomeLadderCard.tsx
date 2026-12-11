import { useEffect, useState } from "react";
import type { LiveLeaderboard, TrackId } from "../../../server/types";

interface Props {
  track: TrackId;
  title: string;
  badge: string;
  href: string;
  fallbackText: string;
  fallbackFooter: string;
}

export default function HomeLadderCard({ track, title, badge, href, fallbackText, fallbackFooter }: Props) {
  const [board, setBoard] = useState<LiveLeaderboard | null>(null);

  useEffect(() => {
    let active = true;
    fetch(`/api/leaderboard?track=${encodeURIComponent(track)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data: LiveLeaderboard | null) => {
        if (active && data) setBoard(data);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [track]);

  const top3 = board?.standings?.slice(0, 3) ?? [];

  return (
    <a href={href} className="card group flex flex-col p-4 transition-colors hover:border-line-strong">
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-semibold">{title}</span>
        <span className="chip font-mono">{badge}</span>
      </div>

      {top3.length > 0 ? (
        <ol className="mt-4 flex flex-1 flex-col gap-2.5">
          {top3.map((s, idx) => (
            <li key={s.id} className="flex items-center gap-2.5">
              <span
                className="w-6 whitespace-nowrap font-mono text-xs font-semibold tabular text-subtle"
                title={s.rankLo === s.rankHi ? `Rank ${s.rankLo}` : `Rank #${idx + 1} (95% range ${s.rankLo}–${s.rankHi})`}
              >
                #{idx + 1}
              </span>
              <span className="min-w-0 flex-1 truncate text-sm font-medium">{s.name}</span>
              <span className="font-mono text-sm tabular">{s.elo}</span>
            </li>
          ))}
        </ol>
      ) : (
        <p className="mt-4 flex-1 text-sm leading-relaxed text-muted">{fallbackText}</p>
      )}

      <span className="mt-4 border-t border-line pt-3 text-xs text-subtle group-hover:text-muted">
        {board && board.totalEpisodes > 0
          ? `${board.standings.length} rated policies · ${board.totalEpisodes.toLocaleString("en-US")} episodes →`
          : fallbackFooter}
      </span>
    </a>
  );
}
