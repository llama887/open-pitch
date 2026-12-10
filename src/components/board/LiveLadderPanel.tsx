import { useEffect, useState } from "react";

type TrackId = "puffer-grf" | "puffer-ocean" | "quadruped";

interface Standing {
  id: string;
  name: string;
  kind: "baseline" | "submission";
  authors: string[];
  policyFormat: string;
  controlArm: string | null;
  elo: number;
  lo: number;
  hi: number;
  rankLo: number;
  rankHi: number;
  games: number;
  w: number;
  d: number;
  l: number;
  scorePct: number;
  validationStatus: string;
}

interface Unrated {
  id: string;
  name: string;
  kind: "baseline" | "submission";
  authors: string[];
  policyFormat: string;
  controlArm: string | null;
  validationStatus: string;
}

interface LiveBoard {
  track: TrackId;
  updatedAt: string;
  totalMatches: number;
  totalEpisodes: number;
  standings: Standing[];
  unratedPolicies: Unrated[];
}

export default function LiveLadderPanel({ track, title }: { track: TrackId; title?: string }) {
  const [board, setBoard] = useState<LiveBoard | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    fetch(`/api/leaderboard?track=${track}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => setBoard(d))
      .catch(() => {})
      .finally(() => setLoading(false));
  }, [track]);

  if (loading) {
    return <div className="card p-5 text-sm text-muted">Loading live standings…</div>;
  }
  if (!board) {
    return null;
  }

  return (
    <div className="card overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-4 py-3">
        <div className="flex items-center gap-2">
          <span className="h-2 w-2 rounded-full bg-good" />
          <h3 className="font-semibold text-sm">{title || "Live Standings"}</h3>
          <span className="chip font-mono !text-[0.65rem]">
            {board.totalEpisodes.toLocaleString("en-US")} episodes
          </span>
        </div>
        <div className="flex items-center gap-2">
          <a href={`/compare/?track=${track}`} className="btn btn-ghost h-8 px-3 text-xs">
            Compare policies
          </a>
          <a href={`/submit/?track=${track}`} className="btn btn-primary h-8 px-3 text-xs">
            Submit policy
          </a>
        </div>
      </div>

      {board.standings.length > 0 ? (
        <div className="overflow-x-auto">
          <table className="table-pitch min-w-[540px]">
            <thead>
              <tr>
                <th className="!pl-4">Rank</th>
                <th>Policy</th>
                <th>Type</th>
                <th className="text-right">Elo · 95% CI</th>
                <th className="text-right">W-D-L</th>
                <th className="text-right">Score %</th>
                <th className="text-right !pr-4">Action</th>
              </tr>
            </thead>
            <tbody>
              {board.standings.map((s) => (
                <tr key={s.id} className="hover:bg-surface-2">
                  <td className="!pl-4 h-display text-lg tabular">
                    {s.rankLo === s.rankHi ? s.rankLo : `${s.rankLo}–${s.rankHi}`}
                  </td>
                  <td>
                    <div className="font-medium text-fg">{s.name}</div>
                    {s.authors.length > 0 && <div className="text-xs text-subtle">{s.authors.join(", ")}</div>}
                  </td>
                  <td>
                    <span className={`chip !h-5 !text-[0.65rem] ${s.kind === "submission" ? "!border-accent/50 !text-accent-text" : ""}`}>
                      {s.kind === "submission" ? "Submitted" : "Baseline"}
                    </span>
                  </td>
                  <td className="text-right font-mono tabular">
                    <span className="font-semibold text-fg">{s.elo}</span>
                    <span className="ml-1.5 text-xs text-subtle">
                      {s.lo}–{s.hi}
                    </span>
                  </td>
                  <td className="text-right font-mono text-xs tabular text-muted">
                    {s.w}-{s.d}-{s.l}
                  </td>
                  <td className="text-right font-mono tabular">{s.scorePct}%</td>
                  <td className="text-right !pr-4">
                    <a
                      href={`/compare/?track=${track}&a=${encodeURIComponent(s.id)}&tab=diff`}
                      className="text-xs font-semibold text-accent-text hover:underline"
                    >
                      Compare →
                    </a>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="p-5 text-sm text-muted">
          No rated head-to-head matches yet for this track.{" "}
          <a href={`/submit/?track=${track}`} className="font-semibold text-fg underline">
            Upload a policy
          </a>{" "}
          or{" "}
          <a href={`/compare/?track=${track}&tab=queue`} className="font-semibold text-fg underline">
            import an eval JSON
          </a>{" "}
          to start the ladder.
        </div>
      )}

      {board.unratedPolicies.length > 0 && (
        <div className="border-t border-line bg-bg-sunk px-4 py-3">
          <p className="text-xs font-semibold text-subtle uppercase tracking-wider">
            Registered / Awaiting Rating ({board.unratedPolicies.length})
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            {board.unratedPolicies.map((p) => (
              <a
                key={p.id}
                href={`/compare/?track=${track}&a=${encodeURIComponent(p.id)}`}
                className="chip hover:border-line-strong hover:text-fg"
              >
                <span>{p.name}</span>
                <span className="font-mono text-[0.65rem] text-subtle">({p.kind})</span>
              </a>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
