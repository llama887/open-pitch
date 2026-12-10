import { useEffect, useMemo, useRef, useState } from "react";
import type { Mode } from "../../sim/env";
import { BOT_BY_ID } from "../../sim/bots";
import { hashSeed } from "../../sim/dmath";
import { href } from "../../lib/site";
import { Stage, type StageHandle } from "./Stage";
import { Scoreboard } from "./Scoreboard";
import { useMatchLoop } from "./useMatchLoop";
import { GoalBanner } from "./Overlays";

interface Props {
  mode: Mode;
  /** Pairings to cycle through, [red, cyan]. */
  pairings: [string, string][];
  controls?: boolean;
  autoLoop?: boolean;
  seedBase?: number;
  className?: string;
}

/** A self-running PufferFootball exhibition match with an optional control strip. */
export default function LiveMatch({ mode, pairings, controls = true, autoLoop = true, seedBase = 1, className = "" }: Props) {
  const [game, setGame] = useState(0);
  const [playing, setPlaying] = useState(true);
  const [speed, setSpeed] = useState(1);

  // Respect reduced motion: start paused; the play button is one tap away.
  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) setPlaying(false);
  }, []);
  const stage = useRef<StageHandle>(null);
  const visible = useRef(true);
  const host = useRef<HTMLDivElement>(null);

  const [a, b] = pairings[game % pairings.length];
  const spec = useMemo(() => ({ track: "pufferfootball" as const, mode, a, b, seed: hashSeed(seedBase, game, a, b) }), [mode, a, b, game, seedBase]);
  const { geom, ui } = useMatchLoop({ spec, playing, speed, stage, visibleRef: visible });

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => (visible.current = e.isIntersecting), { threshold: 0.05 });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    if (!ui.done || !autoLoop) return;
    const t = setTimeout(() => setGame((g) => g + 1), 3500);
    return () => clearTimeout(t);
  }, [ui.done, autoLoop]);

  const status = ui.done ? "ft" : playing ? "live" : "paused";
  const arena = href(`/arena/?red=${a}&cyan=${b}&seed=${spec.seed}`);

  return (
    <div ref={host} className={`card overflow-hidden ${className}`}>
      <Scoreboard a={a} b={b} score={ui.score} tick={ui.tick} status={status} winner={ui.done ? ui.winner : -1} />
      <div className="relative">
        <Stage ref={stage} geom={geom} label={`${BOT_BY_ID[a]?.name} versus ${BOT_BY_ID[b]?.name}, ${mode} PufferFootball match`} />
        {!ui.done && <GoalBanner events={ui.events} tick={ui.tick} a={a} b={b} />}
        {ui.done && (
          <div className="absolute inset-x-0 bottom-3 flex justify-center">
            <span className="rounded-full bg-black/70 px-3 py-1 text-xs font-semibold text-white backdrop-blur">
              {ui.winner === -1 ? "Draw" : `${BOT_BY_ID[ui.winner === 0 ? a : b]?.name} wins`} · {autoLoop ? "next match in 3s" : "full time"}
            </span>
          </div>
        )}
      </div>
      {controls && (
        <div className="flex flex-wrap items-center gap-2 border-t border-line px-3 py-2.5">
          <button type="button" className="btn btn-ghost h-8 px-3" onClick={() => setPlaying((p) => !p)} aria-label={playing ? "Pause" : "Play"}>
            {playing ? (
              <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/></svg>
            ) : (
              <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M7 4.5v15a1 1 0 0 0 1.5.86l12-7.5a1 1 0 0 0 0-1.72l-12-7.5A1 1 0 0 0 7 4.5Z"/></svg>
            )}
          </button>
          <button type="button" className="btn btn-ghost h-8 px-3 text-xs" onClick={() => setGame((g) => g + 1)}>Next match</button>
          <div className="seg" role="group" aria-label="Playback speed">
            {[1, 2, 4].map((s) => (
              <button key={s} type="button" aria-pressed={speed === s} onClick={() => setSpeed(s)} className="!h-7 !px-2.5 font-mono !text-xs">{s}×</button>
            ))}
          </div>
          <a href={arena} className="ml-auto inline-flex h-8 items-center gap-1 rounded-lg px-2 text-xs font-semibold text-muted hover:text-fg">
            Open in Arena <span aria-hidden="true">→</span>
          </a>
        </div>
      )}
    </div>
  );
}
