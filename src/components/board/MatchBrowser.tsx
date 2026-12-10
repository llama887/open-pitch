import { useEffect, useMemo, useRef, useState } from "react";
import type { BoardId, MatchRow } from "../../league/types";
import { BASE, fmtClock, replayHref } from "../../lib/site";

interface Props {
  board: BoardId;
  rounds: number;
  teams: { id: string; name: string }[];
}

const PAGE = 25;

/** Loads a board's full match record on demand and filters it by round and team. */
export default function MatchBrowser({ board, rounds, teams }: Props) {
  const [rows, setRows] = useState<MatchRow[] | null>(null);
  const [state, setState] = useState<"idle" | "loading" | "error">("idle");
  const [round, setRound] = useState<number | "all">(rounds);
  const [team, setTeam] = useState("all");
  const [opponent, setOpponent] = useState("all");
  const roundRef = useRef<HTMLSelectElement>(null);
  const host = useRef<HTMLDivElement>(null);
  const focusAfterLoad = useRef(false);

  useEffect(() => {
    const onPair = (e: Event) => {
      const { team: t, opponent: o } = (e as CustomEvent<{ team: string; opponent: string }>).detail;
      delete (window as unknown as { __h2hPending?: unknown }).__h2hPending;
      setTeam(t);
      setOpponent(o);
      setRound("all");
      setShown(PAGE);
      if (!rows) load(false);
      host.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    };
    window.addEventListener("h2h-select", onPair);
    const w = window as unknown as { __h2hPending?: { team: string; opponent: string } };
    if (w.__h2hPending) {
      onPair(new CustomEvent("h2h-select", { detail: w.__h2hPending }));
    }
    return () => window.removeEventListener("h2h-select", onPair);
  });

  useEffect(() => {
    if (rows && focusAfterLoad.current) {
      focusAfterLoad.current = false;
      roundRef.current?.focus();
    }
  }, [rows]);
  const [shown, setShown] = useState(PAGE);
  const name = (id: string) => teams.find((t) => t.id === id)?.name ?? id;

  const load = (focus = true) => {
    focusAfterLoad.current = focus;
    setState("loading");
    fetch(`${BASE}/data/${board}.json`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((d: MatchRow[]) => { setRows(d); setState("idle"); })
      .catch(() => setState("error"));
  };

  const filtered = useMemo(() => {
    if (!rows) return [];
    return rows
      .filter((m) => (round === "all" || m.r === round) && (team === "all" || m.a === team || m.b === team) && (opponent === "all" || m.a === opponent || m.b === opponent))
      .slice()
      .reverse();
  }, [rows, round, team, opponent]);

  if (!rows) {
    return (
      <div ref={host} className="scroll-mt-20 border-t border-line px-4 py-3">
        <button type="button" onClick={() => load()} disabled={state === "loading"} className="btn btn-ghost h-9 w-full text-xs sm:w-auto">
          {state === "loading" ? "Loading matches…" : state === "error" ? "Couldn't load. Try again" : "Browse every match by round and team"}
        </button>
      </div>
    );
  }

  const sel = "h-9 rounded-lg border border-line bg-surface-2 px-2.5 text-sm text-fg focus:border-line-strong focus:outline-none";
  return (
    <div ref={host} className="scroll-mt-20 border-t border-line">
      <div className="flex flex-wrap items-end gap-3 px-4 py-3">
        <label className="grid gap-1 text-xs font-semibold text-muted">
          Round
          <select ref={roundRef} className={sel} value={round} onChange={(e) => { setRound(e.target.value === "all" ? "all" : +e.target.value); setShown(PAGE); }}>
            <option value="all">All rounds</option>
            {Array.from({ length: rounds }, (_, i) => rounds - i).map((r) => <option key={r} value={r}>Round {r}</option>)}
          </select>
        </label>
        <label className="grid gap-1 text-xs font-semibold text-muted">
          Team
          <select className={sel} value={team} onChange={(e) => { setTeam(e.target.value); setShown(PAGE); }}>
            <option value="all">All teams</option>
            {teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
        </label>
        <label className="grid gap-1 text-xs font-semibold text-muted">
          Against
          <select className={sel} value={opponent} onChange={(e) => { setOpponent(e.target.value); setShown(PAGE); }}>
            <option value="all">Anyone</option>
            {teams.filter((t) => t.id !== team).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
        </label>
        <span className="ml-auto text-xs text-subtle" aria-live="polite">{filtered.length.toLocaleString("en-US")} matches</span>
      </div>
      <ul className="divide-y divide-line border-t border-line">
        {filtered.slice(0, shown).map((m) => (
          <li key={m.id} className="relative flex items-center gap-3 px-4 py-2.5 text-sm hover:bg-surface-2">
            <span className="w-9 shrink-0 font-mono text-xs text-subtle">R{m.r}</span>
            <span className="grid min-w-0 flex-1 grid-cols-[1fr_auto_1fr] items-center gap-2">
              <span className={`truncate text-right ${m.s[0] > m.s[1] ? "font-semibold" : "text-muted"}`}>{name(m.a)}</span>
              <span className="h-display tabular text-lg">{m.s[0]}<span className="px-1 text-subtle">–</span>{m.s[1]}</span>
              <span className={`truncate ${m.s[1] > m.s[0] ? "font-semibold" : "text-muted"}`}>{name(m.b)}</span>
            </span>
            <span className="hidden w-28 shrink-0 whitespace-nowrap text-right font-mono text-xs tabular text-subtle sm:block">
              {fmtClock(m.steps)}{m.steps >= 3000 ? " · TO" : ""}
            </span>
            <a href={replayHref(board, m.id)} className="shrink-0 text-xs font-semibold text-muted after:absolute after:inset-0 after:content-[''] hover:text-fg" aria-label={`Replay ${name(m.a)} ${m.s[0]}–${m.s[1]} ${name(m.b)}, round ${m.r}`}>
              Replay →
            </a>
          </li>
        ))}
        {filtered.length === 0 && <li className="px-4 py-8 text-center text-sm text-subtle">No matches for this filter.</li>}
      </ul>
      {shown < filtered.length && (
        <div className="border-t border-line px-4 py-3 text-center">
          <button type="button" className="btn btn-ghost h-9 text-xs" onClick={() => setShown((n) => n + PAGE * 2)}>
            Show {Math.min(PAGE * 2, filtered.length - shown)} more
          </button>
        </div>
      )}
    </div>
  );
}
