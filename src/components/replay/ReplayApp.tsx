import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { BoardId, MatchRow } from "../../league/types";
import { BOT_BY_ID } from "../../sim/bots";
import type { MatchEvent, Mode, Track } from "../../sim/env";
import { captureFrame, geomOf, type Frame } from "../../sim/frame";
import { MatchRunner } from "../../sim/match";
import { BASE, TRACKS, boardHref, fmtClock, href, teamHref } from "../../lib/site";
import { Stage, type StageHandle } from "../sim/Stage";
import { Scoreboard } from "../sim/Scoreboard";
import { GoalBanner } from "../sim/Overlays";
import { Crest } from "../Crest";

interface Sim {
  frames: Frame[];
  /** Ticks where the rally reset (after a goal): do not interpolate into these. */
  cuts: Set<number>;
  events: MatchEvent[];
  verified: boolean;
  mismatch?: string;
}

function simulate(board: BoardId, m: MatchRow): Sim {
  const [track, mode] = board.split(/-(?=\d+v\d+$)/) as [Track, Mode];
  const r = new MatchRunner({ track, mode, a: m.a, b: m.b, seed: m.seed });
  const frames: Frame[] = [captureFrame(r.env)];
  const cuts = new Set<number>();
  let goals = 0;
  while (!r.env.done) {
    r.step();
    frames.push(captureFrame(r.env));
    const g = r.env.events.filter((e) => e.type === "goal").length;
    if (g !== goals) {
      goals = g;
      cuts.add(frames.length - 1);
    }
  }
  const res = r.result();
  // Compare the full event record, not just the final score: every goal must land on the same tick.
  const goalRec = res.events.flatMap((e) => (e.type === "goal" ? [[e.t, e.slot].join()] : []));
  const same = (x: string[], y: string[]) => x.length === y.length && x.every((v, i) => v === y[i]);
  const ok = res.score[0] === m.s[0] && res.score[1] === m.s[1] && res.steps === m.steps &&
    same(goalRec, m.g.map((g) => g.join()));
  return {
    frames,
    cuts,
    events: res.events,
    verified: ok,
    mismatch: ok ? undefined : `Re-simulated ${res.score[0]}–${res.score[1]} in ${res.steps} ticks; the record says ${m.s[0]}–${m.s[1]} in ${m.steps}.`,
  };
}

export default function ReplayApp() {
  const [state, setState] = useState<
    | { kind: "loading" }
    | { kind: "error"; msg: string }
    | { kind: "ready"; board: BoardId; match: MatchRow; sim: Sim; all: MatchRow[] }
  >({ kind: "loading" });

  useEffect(() => {
    const p = new URLSearchParams(location.search);
    const board = (p.get("board") ?? "pufferfootball-11v11") as BoardId;
    const id = p.get("m");
    if (/^pufferfootball-(2v2|5v5)$/.test(board)) {
      setState({ kind: "error", msg: "PufferFootball is now rated 11v11 only, and the 2v2 and 5v5 tables have been retired along with their match records." });
      return;
    }
    fetch(`${BASE}/data/${board}.json`)
      .then((r) => {
        if (!r.ok) throw new Error(`No match data for board “${board}”.`);
        return r.json() as Promise<MatchRow[]>;
      })
      .then((all) => {
        const match = id ? all.find((x) => x.id === id) : all[all.length - 1];
        if (!match) throw new Error(`Match “${id}” is not in the ${board} record.`);
        // Let the loading state paint before the (short) simulation.
        requestAnimationFrame(() => setState({ kind: "ready", board, match, sim: simulate(board, match), all }));
      })
      .catch((e) => setState({ kind: "error", msg: e.message }));
  }, []);

  if (state.kind === "loading") {
    return <div className="card grid aspect-video place-items-center text-sm text-muted">Re-simulating match from its seed…</div>;
  }
  if (state.kind === "error") {
    return (
      <div className="card p-8 text-center">
        <p className="font-semibold">Replay not found</p>
        <p className="mt-2 text-sm text-muted">{state.msg}</p>
        <a className="btn btn-ghost mt-5" href={boardHref("pufferfootball", "11v11")}>Go to the 11v11 leaderboard</a>
      </div>
    );
  }
  return <Player board={state.board} match={state.match} sim={state.sim} all={state.all} />;
}

function Player({ board, match, sim, all }: { board: BoardId; match: MatchRow; sim: Sim; all: MatchRow[] }) {
  const [track, mode] = board.split(/-(?=\d+v\d+$)/) as [Track, Mode];
  const last = sim.frames.length - 1;
  const [pos, setPos] = useState(0); // fractional tick, for UI (throttled)
  const posRef = useRef(0);
  const [playing, setPlaying] = useState(() => typeof window === "undefined" || !window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  const [speed, setSpeed] = useState(1);

  const [copied, setCopied] = useState<false | "ok" | "fail">(false);
  const stage = useRef<StageHandle>(null);
  const playingRef = useRef(playing);
  const speedRef = useRef(speed);
  playingRef.current = playing;
  speedRef.current = speed;
  const geom = useMemo(() => {
    const r = new MatchRunner({ track, mode, a: match.a, b: match.b, seed: 1 });
    return geomOf(r.env);
  }, [track, mode, match.a, match.b]);

  const seek = useCallback((t: number) => {
    posRef.current = Math.max(0, Math.min(last, t));
    setPos(posRef.current);
  }, [last]);

  useEffect(() => {
    let raf = 0;
    let prevT = performance.now();
    let lastUi = 0;
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      const dt = Math.max(0, Math.min(0.1, (now - prevT) / 1000));
      prevT = now;
      if (playingRef.current) {
        posRef.current = Math.max(0, Math.min(last, posRef.current + (dt * speedRef.current) / 0.05));
        if (posRef.current >= last) setPlaying(false);
      }
      const p = posRef.current;
      const i = Math.floor(p);
      const j = Math.min(last, i + 1);
      const cut = sim.cuts.has(j);
      const alpha = cut ? 0 : p - i;
      const trail: { x: number; y: number }[] = [];
      for (let k = Math.max(0, i - 9); k <= i; k++) {
        if ([...sim.cuts].some((c) => c > k && c <= i)) continue;
        trail.push(sim.frames[k].ball);
      }
      stage.current?.draw(sim.frames[i], sim.frames[j], alpha, playingRef.current ? dt * speedRef.current : 0, { trail });
      if (now - lastUi > 90) {
        lastUi = now;
        setPos(p);
      }
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [sim, last, geom.pps]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      // Text fields and the timeline slider keep their own keys. Everywhere else in the page,
      // arrows seek. Space keeps native activation on buttons and links, and toggles play elsewhere.
      if (t?.closest("textarea, select, [contenteditable], input:not([type=range])")) return;
      if (t?.matches("input[type=range]") && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
        e.preventDefault();
        seek(posRef.current + (e.key === "ArrowRight" ? 20 : -20));
        return;
      }
      if ((e.key === " " || e.key === "Enter") && t?.closest("button, a, summary")) return;
      if (e.key === "ArrowLeft" || e.key === "ArrowRight") e.preventDefault();
      if (e.key === " " || e.key === "k") {
        e.preventDefault();
        if (posRef.current >= last) seek(0);
        setPlaying((x) => !x);
      } else if (e.key === "ArrowRight" || e.key === "l") seek(posRef.current + 100);
      else if (e.key === "ArrowLeft" || e.key === "j") seek(posRef.current - 100);
      else if (e.key === ",") { setPlaying(false); seek(Math.round(posRef.current) - 1); }
      else if (e.key === ".") { setPlaying(false); seek(Math.round(posRef.current) + 1); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [seek, last]);

  useEffect(() => {
    const A0 = BOT_BY_ID[match.a]?.name ?? match.a;
    const B0 = BOT_BY_ID[match.b]?.name ?? match.b;
    document.title = `${A0} ${match.s[0]}–${match.s[1]} ${B0} · ${TRACKS[track].name} ${mode} R${match.r} · Replay`;
    const h = document.getElementById("replay-title");
    if (h) h.textContent = `${A0} ${match.s[0]}–${match.s[1]} ${B0}`;
    const sub = document.getElementById("replay-sub");
    if (sub) sub.textContent = `Replay · ${TRACKS[track].name} ${mode} · round ${match.r}`;
  }, [match, track, mode]);

  // Jump to the build-up (2 s before a goal) and play through it,
  // unless the reader prefers reduced motion; then hold on the moment itself.
  const jumpTo = (e: MatchEvent) => {
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (still) {
      setPlaying(false);
      seek(e.t);
      return;
    }
    seek(Math.max(0, e.t - 40));
    setPlaying(true);
  };

  const tick = Math.round(pos);
  const f = sim.frames[Math.min(last, tick)];
  const done = tick >= last;
  const A = BOT_BY_ID[match.a]?.name ?? match.a;
  const B = BOT_BY_ID[match.b]?.name ?? match.b;
  const seen = sim.events.filter((e) => e.t <= tick);
  const idx = all.findIndex((x) => x.id === match.id);
  const prev = idx > 0 ? all[idx - 1] : null;
  const next = idx >= 0 && idx < all.length - 1 ? all[idx + 1] : null;
  const link = (m: MatchRow) => `?board=${board}&m=${m.id}`;
  const label = (m: MatchRow) => `${BOT_BY_ID[m.a]?.name} ${m.s[0]}–${m.s[1]} ${BOT_BY_ID[m.b]?.name}`;

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
      <div className="min-w-0">
        <div className="card overflow-hidden">
          <Scoreboard a={match.a} b={match.b} score={f.score} tick={tick} maxTicks={last} status={done ? "ft" : "replay"} winner={done ? (match.s[0] > match.s[1] ? 0 : match.s[1] > match.s[0] ? 1 : -1) : -1} />
          <div className="relative">
            <Stage ref={stage} geom={geom} label={`Replay of ${A} versus ${B}`} />
            {!done && <GoalBanner events={sim.events} tick={tick} a={match.a} b={match.b} />}
          </div>
          <div className="border-t border-line px-3 pb-3 pt-3">
            <div className="relative h-6">
              {sim.events.map((e, k) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => jumpTo(e)}
                  className="absolute -top-1 grid h-7 w-7 -translate-x-1/2 place-items-center rounded-full hover:bg-surface-3"
                  style={{ left: `${(e.t / last) * 100}%` }}
                  aria-label={`Goal at ${fmtClock(e.t)}`}
                  title={`Goal · ${fmtClock(e.t)}`}
                >
                  <span className="block h-4 w-4 rounded-full border-2 border-surface" style={{ background: e.slot === 0 ? "#e5484d" : "#22c7c9" }} />
                </button>
              ))}
            </div>
            <input
              type="range"
              min={0}
              max={last}
              step={1}
              value={tick}
              onChange={(e) => { seek(+e.target.value); }}
              className="mt-1 w-full accent-[var(--accent)]"
              aria-label="Match timeline"
              aria-valuetext={`${fmtClock(tick)} of ${fmtClock(last)}`}
            />
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <button
                type="button"
                className="btn btn-primary h-9 w-11 !px-0"
                onClick={() => { if (done) seek(0); setPlaying((x) => !x || done); }}
                aria-label={playing && !done ? "Pause" : "Play"}
              >
                {playing && !done ? (
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/></svg>
                ) : (
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M7 4.5v15a1 1 0 0 0 1.5.86l12-7.5a1 1 0 0 0 0-1.72l-12-7.5A1 1 0 0 0 7 4.5Z"/></svg>
                )}
              </button>
              <span className="font-mono text-xs tabular text-muted">{fmtClock(tick)} / {fmtClock(last)}</span>
              <div className="seg ml-auto" role="group" aria-label="Speed">
                {[0.5, 1, 2, 4].map((s) => (
                  <button key={s} type="button" aria-pressed={speed === s} onClick={() => setSpeed(s)} className="!h-7 !px-2 font-mono !text-xs">{s}×</button>
                ))}
              </div>
            </div>
            <p className="mt-2 hidden text-[0.7rem] text-subtle sm:block">
              <kbd className="font-mono">Space</kbd> play/pause · <kbd className="font-mono">←</kbd><kbd className="font-mono">→</kbd> ±5 s · <kbd className="font-mono">,</kbd><kbd className="font-mono">.</kbd> step one tick · click a marker to jump
            </p>
          </div>
        </div>
      </div>

      <aside className="flex flex-col gap-4">
        <div className={`card flex gap-3 p-4 text-sm ${sim.verified ? "" : "!border-bad/50"}`}>
          {sim.verified ? (
            <svg className="mt-0.5 shrink-0 text-good" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 3l7 3v5c0 4.5-3 8.5-7 10-4-1.5-7-5.5-7-10V6z"/><path d="m9 12 2 2 4-4"/></svg>
          ) : (
            <svg className="mt-0.5 shrink-0 text-bad" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v6M12 16.5v.5"/></svg>
          )}
          <div>
            <p className="font-semibold">{sim.verified ? "Verified replay" : "Replay mismatch"}</p>
            <p className="mt-0.5 text-muted">
              {sim.verified
                ? `Re-simulated in your browser from seed ${match.seed}. Score, length and all ${sim.events.length} goals match the rated record.`
                : sim.mismatch}
            </p>
          </div>
        </div>

        <div className="card p-4">
          <p className="eyebrow">Match</p>
          <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
            <dt className="text-subtle">Board</dt>
            <dd><a className="hover:underline" href={boardHref(track, mode)}>{TRACKS[track].name} {mode}</a></dd>
            <dt className="text-subtle">Round</dt><dd className="font-mono tabular">R{match.r}</dd>
            <dt className="text-subtle">ID</dt><dd className="truncate font-mono text-xs leading-5">{match.id}</dd>
            <dt className="text-subtle">Result</dt>
            <dd>{match.s[0] === match.s[1] ? "Draw" : `${match.s[0] > match.s[1] ? A : B} win`} {match.s[0]}–{match.s[1]}{match.steps >= 3000 ? " (time)" : ""}</dd>
          </dl>
          <div className="mt-4 grid gap-2">
            {[{ id: match.a, side: "Red", c: "#e5484d" }, { id: match.b, side: "Cyan", c: "#22c7c9" }].map((t) => (
              <a key={t.side} href={teamHref(t.id, track, mode)} className="flex items-center gap-2.5 rounded-lg border border-line px-3 py-2 hover:bg-surface-2">
                <span className="h-5 w-1 rounded-full" style={{ background: t.c }} aria-hidden="true" />
                <Crest id={t.id} size={24} />
                <span className="flex-1 truncate text-sm font-medium">{BOT_BY_ID[t.id]?.name}</span>
                <span className="text-xs text-subtle">{t.side}</span>
              </a>
            ))}
          </div>
          <a
            className="btn btn-ghost mt-3 h-9 w-full text-xs"
            href={href(`/arena/?red=${match.a}&cyan=${match.b}&seed=${match.seed}`)}
          >
            Run this seed in the Arena
          </a>
          <button
            type="button"
            className="btn btn-ghost mt-2 h-9 w-full text-xs"
            onClick={() => {
              const done = (ok: boolean) => { setCopied(ok ? "ok" : "fail"); setTimeout(() => setCopied(false), 2000); };
              if (navigator.clipboard) navigator.clipboard.writeText(location.href).then(() => done(true), () => done(false));
              else done(false);
            }}
          >
            {copied === "ok" ? "Link copied" : copied === "fail" ? "Copy failed: use the address bar" : "Copy link to this replay"}
          </button>
        </div>

        <div className="card p-4">
          <p className="eyebrow">Events</p>
          {sim.events.length === 0 ? (
            <p className="mt-3 text-sm text-subtle">No goals. Decided on time.</p>
          ) : (
            <ol className="mt-3 flex max-h-72 flex-col gap-1 overflow-y-auto pr-1 text-sm">
              {sim.events.map((e, k) => (
                <li key={k}>
                  <button
                    type="button"
                    onClick={() => jumpTo(e)}
                    className={`flex w-full items-start gap-2.5 rounded-md px-2 py-1.5 text-left hover:bg-surface-2 ${seen.includes(e) ? "bg-surface-2/60" : ""}`}
                  >
                    <span className="mt-0.5 w-9 shrink-0 font-mono text-xs tabular text-subtle">{fmtClock(e.t)}</span>
                    <span><span className="font-semibold" style={{ color: e.slot === 0 ? "var(--red)" : "var(--cyan)" }}>Goal</span> <span className="text-muted">{e.slot === 0 ? A : B}</span></span>
                  </button>
                </li>
              ))}
            </ol>
          )}
        </div>

        <div className="flex gap-2">
          {prev ? <a className="btn btn-ghost !h-auto min-h-9 min-w-0 flex-1 flex-col !items-start !gap-0 py-1.5 text-xs" href={link(prev)} aria-label={`Previous match: ${label(prev)}`}><span className="text-subtle">← Previous</span><span className="w-full truncate text-left">{label(prev)}</span></a> : <span className="flex-1" />}
          {next ? <a className="btn btn-ghost !h-auto min-h-9 min-w-0 flex-1 flex-col !items-end !gap-0 py-1.5 text-xs" href={link(next)} aria-label={`Next match: ${label(next)}`}><span className="text-subtle">Next →</span><span className="w-full truncate text-right">{label(next)}</span></a> : <span className="flex-1" />}
        </div>
      </aside>
    </div>
  );
}
