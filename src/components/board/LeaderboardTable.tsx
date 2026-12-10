import { useEffect, useMemo, useState } from "react";
import type { Standing } from "../../league/types";
import { Crest } from "../Crest";
import { botColor, teamHref } from "../../lib/site";
import type { Mode, Track } from "../../sim/env";

type SortKey = "elo" | "games" | "win" | "gd";

interface Props {
  standings: Standing[];
  track: Track;
  mode: Mode;
}

const pct = (s: Standing) => (s.w + 0.5 * s.d) / Math.max(1, s.games);

/** Rank range: the best and worst positions the bootstrap can't rule out. */
export function rankText(s: Standing) {
  return s.rankLo === s.rankHi ? String(s.rankLo) : `${s.rankLo}–${s.rankHi}`;
}


function Spark({ s, min, max }: { s: Standing; min: number; max: number }) {
  const pts = s.history.map((v, i) => [i, v] as const).filter((p): p is readonly [number, number] => p[1] !== null);
  if (pts.length < 2) return null;
  const W = 84, H = 26, n = s.history.length - 1;
  const x = (i: number) => (i / n) * (W - 4) + 2;
  const y = (v: number) => H - 3 - ((Math.max(min, Math.min(max, v)) - min) / Math.max(1, max - min)) * (H - 6);
  const d = pts.map(([i, v], k) => `${k ? "L" : "M"}${x(i).toFixed(1)} ${y(v).toFixed(1)}`).join(" ");
  const last = pts[pts.length - 1];
  return (
    <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} aria-hidden="true" className="overflow-visible">
      <path d={d} fill="none" stroke={botColor(s.id)} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
      <circle cx={x(last[0])} cy={y(last[1])} r="2.5" fill={botColor(s.id)} />
    </svg>
  );
}

/** Rating with its 95% interval on a shared axis. */
function RatingBar({ s, lo, hi }: { s: Standing; lo: number; hi: number }) {
  const span = Math.max(1, hi - lo);
  const L = Math.max(0, ((s.lo - lo) / span) * 100);
  const R = Math.min(100, ((s.hi - lo) / span) * 100);
  const P = Math.max(0, Math.min(100, ((s.elo - lo) / span) * 100));
  return (
    <div className="relative h-3 w-full min-w-[80px]" aria-hidden="true">
      <div className="absolute inset-x-0 top-1/2 h-px -translate-y-1/2 bg-line" />
      <div className="absolute top-1/2 h-[5px] -translate-y-1/2 rounded-full" style={{ left: `${L}%`, width: `${Math.max(R - L, 1)}%`, background: `color-mix(in oklab, ${botColor(s.id)} 45%, transparent)` }} />
      <div className="absolute top-1/2 h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full ring-2 ring-surface" style={{ left: `${P}%`, background: botColor(s.id) }} />
    </div>
  );
}

// Keys whose natural order is high-to-low; dir 1 means natural order.
const DESC_FIRST: Record<SortKey, boolean> = { elo: true, games: true, win: true, gd: true };

export default function LeaderboardTable({ standings, track, mode }: Props) {
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: "elo", dir: 1 });
  const [q, setQ] = useState("");
  // Server HTML shows the table at once; the controls switch on when their handlers are live,
  // so nothing typed or clicked during load is silently dropped.
  const [ready, setReady] = useState(false);
  useEffect(() => setReady(true), []);

  const rows = useMemo(() => {
    const val = (s: Standing): number => {
      switch (sort.key) {
        case "elo": return -s.elo;
        case "games": return -s.games;
        case "win": return -pct(s);
        case "gd": return -(s.gf - s.ga);
      }
    };
    return standings
      .filter((s) => !q || s.name.toLowerCase().includes(q.toLowerCase()) || s.id.includes(q.toLowerCase()))
      .slice()
      .sort((a, b) => (val(a) - val(b)) * sort.dir || b.elo - a.elo);
  }, [standings, sort, q]);

  // Random sits far below the field; keep it from flattening everyone else's sparkline.
  const field = standings.filter((s) => s.id !== "random");
  const all = field.flatMap((s) => s.history.filter((v): v is number => v !== null));
  const hMin = Math.min(...all), hMax = Math.max(...all);
  // Axis from the field (Random excluded) so the bars that matter get the width; outliers clamp at the edge.
  const ciLo = Math.min(...field.map((s) => s.lo)) - 10;
  const ciHi = Math.max(...field.map((s) => s.hi)) + 10;

  // A render function rather than a component, so header buttons keep focus across re-sorts.
  const th = (k: SortKey, children: React.ReactNode, className = "", title?: string) => {
    const on = sort.key === k;
    const ascending = (sort.dir === 1) !== DESC_FIRST[k];
    return (
      <th key={k} className={className} aria-sort={on ? (ascending ? "ascending" : "descending") : "none"} title={title}>
        <button
          type="button"
          disabled={!ready}
          className={`-my-2 inline-flex min-h-8 items-center gap-1 uppercase tracking-[0.1em] hover:text-fg disabled:cursor-wait ${on ? "text-fg" : ""}`}
          onClick={() => setSort((s) => ({ key: k, dir: s.key === k ? (s.dir === 1 ? -1 : 1) : 1 }))}
        >
          {children}
          <span aria-hidden="true" className={`text-[0.6rem] ${on ? "opacity-100" : "opacity-0"}`}>{ascending ? "▲" : "▼"}</span>
        </button>
      </th>
    );
  };

  return (
    <div className="card overflow-hidden">
      <div className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-3">
        <label className="relative flex min-w-0 flex-1 items-center sm:max-w-xs">
          <span className="sr-only">Filter teams</span>
          <svg className="pointer-events-none absolute left-3 text-subtle" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
          <input
            value={q}
            disabled={!ready}
            aria-busy={!ready}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Filter teams"
            className="h-9 w-full rounded-lg border border-line bg-surface-2 pl-9 pr-3 text-sm text-fg placeholder:text-muted focus:border-line-strong focus:outline-none"
          />
        </label>
        <p className="ml-auto text-xs text-subtle">
          <span className="hidden sm:inline">Sort by any column · bars show each rating's 95% interval</span>
          <span className="sm:hidden">Tap a column to sort</span>
        </p>
      </div>
      <div className="overflow-x-auto">
        <table className="table-pitch min-w-[300px]">
          <caption className="sr-only">{`PufferFootball ${mode} standings, ordered by rating. Rank is the range of positions the 95% bootstrap cannot rule out.`}</caption>
          <thead>
            <tr>
              <th className="w-14 !pl-3 sm:w-16 sm:!pl-4" title="Range of positions the 95% bootstrap can't rule out: best = 1 + teams clearly ahead, worst = teams − teams clearly behind">Rank</th>
              <th>Team</th>
              {th("elo", "Rating", "text-right", "Bradley–Terry rating on the Elo scale")}
              <th className="hidden w-[20%] md:table-cell"><span className="sr-only">95% interval</span></th>
              {th("games", "GP", "hidden text-right lg:table-cell", "Games played")}
              <th className="hidden text-right sm:table-cell">W-D-L</th>
              {th("win", "Score", "text-right", "Share of available points: win = 1, draw = ½")}
              {th("gd", "GD", "hidden text-right xl:table-cell", "Goal difference")}
              <th className="hidden 2xl:table-cell">Form</th>
              <th className="hidden !pr-4 text-right sm:table-cell">Trend</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((s) => (
              <tr key={s.id} className="group relative transition-colors hover:bg-surface-2">
                <td className="!pl-3 sm:!pl-4">
                  <div className="flex items-center gap-2">
                    <span className="h-display whitespace-nowrap text-lg tabular" aria-hidden="true">{rankText(s)}</span>
                    <span className="sr-only">{s.rankLo === s.rankHi ? `Rank ${s.rankLo}` : `Rank ${s.rankLo} to ${s.rankHi}`}</span>
                  </div>
                </td>
                <td className="min-w-[118px] sm:min-w-[150px]">
                  <a href={teamHref(s.id, track, mode)} className="flex items-center gap-2.5 after:absolute after:inset-0 after:content-['']">
                    <span className="hidden min-[400px]:inline-grid"><Crest id={s.id} size={30} /></span>
                    <span className="min-w-0">
                      <span className="block truncate font-semibold group-hover:underline group-hover:decoration-line-strong group-hover:underline-offset-4">{s.name}</span>
                      <span className="flex items-center gap-x-1.5 whitespace-nowrap text-xs text-subtle">
                        <span className="hidden sm:inline">House bot</span>
                        <span className="font-mono sm:hidden">{s.games} GP · {s.w}-{s.d}-{s.l}</span>
                        {s.since > 1 && <span>· from R{s.since}</span>}
                        {s.provisional && <span className="text-warn">· provisional</span>}
                      </span>
                    </span>
                  </a>
                </td>
                <td className="text-right">
                  <div className="font-mono text-[0.95rem] font-semibold tabular">{s.elo}</div>
                  <div className="whitespace-nowrap font-mono text-[0.68rem] tabular text-subtle">{s.lo}–{s.hi}</div>
                </td>
                <td className="hidden align-middle md:table-cell">
                  {s.hi < ciLo ? <span className="text-xs text-subtle">← below scale</span> : <RatingBar s={s} lo={ciLo} hi={ciHi} />}
                </td>
                <td className="hidden text-right font-mono tabular text-muted lg:table-cell">{s.games}</td>
                <td className="hidden whitespace-nowrap text-right font-mono tabular text-muted sm:table-cell">{s.w}-{s.d}-{s.l}</td>
                <td className="text-right font-mono tabular">{(pct(s) * 100).toFixed(0)}%</td>
                <td className={`hidden text-right font-mono tabular xl:table-cell ${s.gf - s.ga > 0 ? "text-good" : s.gf - s.ga < 0 ? "text-bad" : "text-muted"}`}>{s.gf - s.ga > 0 ? "+" : ""}{s.gf - s.ga}</td>
                <td className="hidden 2xl:table-cell">
                  <div className="flex gap-1" aria-label={`Last five: ${s.form.join(" ")}`}>
                    {s.form.map((f, i) => (
                      <span key={i} className={`grid h-5 w-5 place-items-center rounded-[5px] font-mono text-[0.62rem] font-bold ${f === "W" ? "bg-good/15 text-good" : f === "L" ? "bg-bad/15 text-bad" : "bg-surface-3 text-muted"}`}>{f}</span>
                    ))}
                  </div>
                </td>
                <td className="hidden !pr-4 text-right sm:table-cell">
                  {s.id === "random" ? <span className="text-xs text-subtle">off-chart</span> : <div className="inline-block"><Spark s={s} min={hMin} max={hMax} /></div>}
                </td>
              </tr>
            ))}
            {rows.length === 0 && (
              <tr><td colSpan={12} className="!py-10 text-center text-sm text-subtle">No team matches “{q}”.</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
