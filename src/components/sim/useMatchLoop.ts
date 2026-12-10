import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { ppsForMode, SoccerEnv, type MatchEvent } from "../../sim/env";
import { captureFrame, capturePrevFrame, geomOf, type FieldGeom, type Frame } from "../../sim/frame";
import { MatchRunner, type MatchSpec } from "../../sim/match";
import type { StageHandle } from "./Stage";

export interface LoopUi {
  score: [number, number];
  tick: number;
  done: boolean;
  winner: 0 | 1 | -1;
  events: MatchEvent[];
}

interface Opts {
  spec: MatchSpec;
  playing: boolean;
  speed: number;
  stage: RefObject<StageHandle | null>;
  /** Read each frame; return [steer, throttle] to drive red #1, or null. */
  human?: RefObject<[number, number] | null>;
  /** Called after each sim tick (for the observation inspector etc.). */
  onTick?: (runner: MatchRunner) => void;
  /** Pause when scrolled out of view or the tab is hidden. */
  visibleRef?: RefObject<boolean>;
  /** Bump to restart the same spec from kickoff. */
  resetKey?: number;
}

const DT = 0.05;

/** Runs a live match: fixed 20 Hz sim, interpolated render at display rate. */
export function useMatchLoop({ spec, playing, speed, stage, human, onTick, visibleRef, resetKey = 0 }: Opts) {
  const runnerRef = useRef<MatchRunner | null>(null);
  const framesRef = useRef<{ prev: Frame; cur: Frame } | null>(null);
  const trailRef = useRef<{ x: number; y: number }[]>([]);
  const geom: FieldGeom = useMemo(
    () => geomOf(new SoccerEnv({ playersPerSide: ppsForMode(spec.mode), seed: 1 })),
    [spec.mode, spec.track],
  );
  const [ui, setUi] = useState<LoopUi>({ score: [0, 0], tick: 0, done: false, winner: -1, events: [] });
  const playingRef = useRef(playing);
  const speedRef = useRef(speed);
  const onTickRef = useRef(onTick);
  playingRef.current = playing;
  speedRef.current = speed;
  onTickRef.current = onTick;
  const specKey = `${spec.track}|${spec.mode}|${spec.a}|${spec.b}|${spec.seed}|${resetKey}`;

  useEffect(() => {
    const r = new MatchRunner(spec);
    runnerRef.current = r;
    const cur = captureFrame(r.env);
    framesRef.current = { prev: cur, cur };
    trailRef.current = [];
    setUi({ score: [0, 0], tick: 0, done: false, winner: -1, events: [] });

    let raf = 0;
    let last = performance.now();
    let acc = 0;
    let lastUi = 0;
    let lastEvents = 0;
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      const runner = runnerRef.current!;
      const visible = visibleRef ? visibleRef.current !== false : true;
      if (!visible || document.hidden) return;
      if (playingRef.current && !runner.env.done) {
        acc += dt * speedRef.current;
        let steps = 0;
        while (acc >= DT && steps < 12 && !runner.env.done) {
          runner.human = human?.current ?? null;
          runner.step();
          acc -= DT;
          steps++;
          const c = captureFrame(runner.env);
          framesRef.current = { prev: capturePrevFrame(runner.env, c), cur: c };
          const t = trailRef.current;
          t.push({ x: c.ball.x, y: c.ball.y });
          if (t.length > 10) t.shift();
          if (runner.env.events.length && runner.env.events[runner.env.events.length - 1]?.type === "goal" && runner.env.events.length !== lastEvents) {
            trailRef.current = [];
          }
          onTickRef.current?.(runner);
        }
        if (runner.env.done) acc = 0;
      }
      const f = framesRef.current!;
      const alpha = playingRef.current && !runner.env.done ? Math.min(1, acc / DT) : 1;
      stage.current?.draw(f.prev, f.cur, alpha, dt * (playingRef.current ? speedRef.current : 0), {
        trail: trailRef.current,
        human: human?.current ? 0 : null,
      });
      const ev = runner.env.events;
      if (now - lastUi > 120 || ev.length !== lastEvents || runner.env.done) {
        lastUi = now;
        lastEvents = ev.length;
        const e = runner.env;
        setUi((u) =>
          u.tick === e.tick && u.events.length === ev.length && u.done === e.done
            ? u
            : { score: [e.scores[0], e.scores[1]], tick: e.tick, done: e.done, winner: e.winner, events: ev.slice() },
        );
      }
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [specKey]);

  return { geom, ui, runnerRef };
}
