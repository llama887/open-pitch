import { useEffect, useState } from "react";
import { COMPETITION_TRACKS, type CompetitionTrackId } from "../../lib/site";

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
  track: CompetitionTrackId;
  updatedAt: string;
  totalMatches: number;
  totalEpisodes: number;
  standings: Standing[];
  replayByPolicy?: Record<string, string>;
  unratedPolicies: Unrated[];
}

const DEFAULT_AUTHORS = new Set(["Built-in AI", "Google Research Football", "Imported", "Anonymous"]);

function splitPolicyName(raw: string): { main: string; sub?: string } {
  const m = raw.match(/^(.+?)\s*\((seed\d+)\s*·\s*(it\d+)\)$/i);
  if (m) return { main: `${m[1].replace(/-56k|-48k/i, "")} · ${m[2]}`, sub: m[3] };
  return { main: raw };
}

export default function LiveLadderPanel({
  track,
  title = "Live standings",
  emptyNote,
  fullTableHref,
}: {
  track: CompetitionTrackId;
  title?: string;
  emptyNote?: string;
  fullTableHref?: string;
}) {
  const [board, setBoard] = useState<LiveBoard | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    fetch(`/api/leaderboard?track=${track}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => setBoard(d))
      .catch(() => {})
      .finally(() => setLoading(false));
  }, [track]);

  const meta = COMPETITION_TRACKS[track];

  if (loading) {
    return (
      <div className="card p-5 text-sm text-muted">
        Loading {meta.label} standings…
      </div>
    );
  }
  if (!board) return <p role="alert">Standings are unavailable. Please reload to try again.</p>;

  const hasSubmissions = board.standings.some((s) => s.kind === "submission");
  const hasBaselines = board.standings.some((s) => s.kind === "baseline");
  const showKindBadge = hasSubmissions && hasBaselines;

  return (
    <div className="card overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-4 py-3">
        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`h-2 w-2 rounded-full ${board.standings.length > 0 ? "bg-good" : "bg-subtle"}`}
            aria-hidden="true"
          />
          <h3 className="text-sm font-semibold text-fg">{title}</h3>
          {board.totalEpisodes > 0 && (
            <span className="chip font-mono !text-[0.68rem] tabular">
              {board.totalEpisodes.toLocaleString("en-US")} episodes
            </span>
          )}
        </div>
        {fullTableHref && (
          <a href={fullTableHref} className="text-xs font-semibold text-muted hover:text-fg">
            Go2 spec &amp; replays →
          </a>
        )}
      </div>

      {board.standings.length > 0 || board.unratedPolicies.length > 0 ? (
        <div className="overflow-x-auto">
          <table className="table-pitch ladder">
            <thead>
              <tr>
                <th className="!pl-4 w-16">Rank</th>
                <th>Policy</th>
                <th className="text-right">Elo</th>
                <th className="text-right">W–D–L</th>
                <th className="text-right" title="Unadjusted win + ½ draw share; Elo adjusts for opponent strength">Score</th>
                <th className="text-right !pr-4">Matchup</th>
              </tr>
            </thead>
            <tbody>
              {board.standings.map((s, idx) => {
                const customAuthors = s.authors.filter((a) => !DEFAULT_AUTHORS.has(a));
                const parsed = splitPolicyName(s.name);
                return (
                  <tr key={s.id} className="hover:bg-surface-2">
                    <td
                      className="!pl-4 align-middle whitespace-nowrap"
                      title={s.rankLo === s.rankHi ? `Rank ${s.rankLo}` : `Rank #${idx + 1} (95% bootstrap range ${s.rankLo}–${s.rankHi})`}
                    >
                      <span className="rank tabular">{idx + 1}</span>
                      {s.rankLo !== s.rankHi && (
                        <span className="hidden">
                          ({s.rankLo}–{s.rankHi})
                        </span>
                      )}
                    </td>
                    <td className="align-middle">
                      <div className="flex items-center gap-2.5">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                              <span className="font-medium text-fg" title={s.name}>{parsed.main}</span>
                            {parsed.sub && (
                              <span className="font-mono text-[0.68rem] text-subtle">{parsed.sub}</span>
                            )}
                            {showKindBadge && s.kind === "submission" && (
                              <span className="chip !h-5 !border-accent/50 !text-[0.65rem] !text-accent-text">
                                Submitted
                              </span>
                            )}
                          </div>
                          {customAuthors.length > 0 && (
                            <div className="text-xs text-subtle">{customAuthors.join(", ")}</div>
                          )}
                        </div>
                      </div>
                    </td>
                    <td className="align-middle text-right font-mono tabular whitespace-nowrap">
                      <span className="font-semibold text-fg">{s.elo}</span>
                      <span className="block text-[.7rem] text-subtle">
                        {s.lo}–{s.hi}
                      </span>
                    </td>
                    <td className="align-middle text-right font-mono text-sm tabular text-muted whitespace-nowrap">
                      <span>{s.w}–{s.d}–{s.l}</span>
                      <span className="block text-[0.68rem] text-subtle">({s.games.toLocaleString("en-US")})</span>
                    </td>
                    <td className="align-middle text-right font-mono text-sm tabular whitespace-nowrap">
                      {s.scorePct.toFixed(1)}%
                    </td>
                    <td className="align-middle text-right !pr-4 whitespace-nowrap">
                      <a
                        href={`/compare/?track=${track}&a=${encodeURIComponent(s.id)}&tab=diff`}
                        className="text-xs font-bold text-cyan hover:underline"
                      >
                        Compare →
                      </a>
                      {board.replayByPolicy?.[s.id] && (
                        <a className="block py-1 text-xs font-bold text-cyan hover:underline"
                          aria-label={`Watch ${s.name} replay`} href={board.replayByPolicy[s.id]}>▶ Replay</a>
                      )}
                    </td>
                  </tr>
                );
              })}

              {board.unratedPolicies.map((p) => {
                const customAuthors = p.authors.filter((a) => !DEFAULT_AUTHORS.has(a));
                return (
                  <tr key={p.id} className="bg-bg-sunk/50 hover:bg-surface-2">
                    <td className="!pl-4 align-middle font-mono text-xs text-subtle">—</td>
                    <td className="align-middle">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium text-muted">{p.name}</span>
                        {p.kind === "submission" && (
                          <span className="chip !h-5 !border-accent/40 !text-[0.65rem] !text-accent-text">
                            Submitted
                          </span>
                        )}
                      </div>
                      {customAuthors.length > 0 && (
                        <div className="text-xs text-subtle">{customAuthors.join(", ")}</div>
                      )}
                    </td>
                    <td className="align-middle text-right font-mono text-xs text-subtle">
                      Unrated
                    </td>
                    {/* Keep the same columns as rated rows when W–D–L and score are hidden. */}
                    <td className="text-right text-subtle">—</td>
                    <td className="text-right text-subtle">—</td>
                    <td className="align-middle text-right !pr-4 whitespace-nowrap">
                      <a
                        href={`/compare/?track=${track}&a=${encodeURIComponent(p.id)}`}
                        className="text-xs font-semibold text-muted hover:text-fg hover:underline"
                      >
                        Compare →
                      </a>
                      {board.replayByPolicy?.[p.id] && (
                        <a className="block py-1 text-xs font-bold text-cyan hover:underline"
                          aria-label={`Watch ${p.name} replay`} href={board.replayByPolicy[p.id]}>▶ Replay</a>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="p-5 text-sm leading-relaxed text-muted">
          {emptyNote || (
            <>
              No real head-to-head evaluations recorded yet for <strong className="text-fg">{meta.fullName}</strong>.{" "}
              <a href={`/submit/?track=${track}`} className="font-semibold text-fg underline">
                Submit a policy
              </a>{" "}
              or{" "}
              <a href={`/compare/?track=${track}&tab=queue`} className="font-semibold text-fg underline">
                import offline eval JSON
              </a>{" "}
              to publish the first ratings.
            </>
          )}
        </div>
      )}
    </div>
  );
}
