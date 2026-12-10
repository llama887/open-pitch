import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BOTS, BOT_BY_ID } from "../../sim/bots";
import { obsSize, ppsForMode, type Mode } from "../../sim/env";

/** PufferFootball is played 11v11 only. */
const MODE: Mode = "11v11";
import type { MatchRunner } from "../../sim/match";
import { fmtClock, href } from "../../lib/site";
import { Stage, type StageHandle } from "../sim/Stage";
import { Scoreboard } from "../sim/Scoreboard";
import { GoalBanner } from "../sim/Overlays";
import { useMatchLoop } from "../sim/useMatchLoop";
import ObsInspector from "./ObsInspector";

function readParams() {
  const p = new URLSearchParams(typeof location !== "undefined" ? location.search : "");
  const red = BOT_BY_ID[p.get("red") ?? ""] ? p.get("red")! : "zonal-v2";
  const cyan = BOT_BY_ID[p.get("cyan") ?? ""] ? p.get("cyan")! : "striker";
  const seed = Number.parseInt(p.get("seed") ?? "", 10);
  return { red, cyan, seed: Number.isFinite(seed) ? seed >>> 0 : 1 + Math.floor(Math.random() * 99999) };
}

function TeamSelect({ label, value, onChange, side }: { label: string; value: string; onChange: (v: string) => void; side: "red" | "cyan" }) {
  return (
    <label className="flex min-w-0 flex-col gap-1.5">
      <span className="flex items-center gap-1.5 text-xs font-semibold text-muted">
        <span className="h-3 w-1 rounded-full" style={{ background: side === "red" ? "#e5484d" : "#22c7c9" }} aria-hidden="true" />
        {label}
      </span>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="h-10 w-full rounded-lg border border-line bg-surface-2 px-3 text-sm font-medium text-fg focus:border-line-strong focus:outline-none"
      >
        {BOTS.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
      </select>
    </label>
  );
}

const KEYMAP: Record<string, "l" | "r" | "u" | "d"> = { a: "l", arrowleft: "l", d: "r", arrowright: "r", w: "u", arrowup: "u", s: "d", arrowdown: "d" };

export default function ArenaApp() {
  const init = useMemo(readParams, []);
  const [red, setRed] = useState(init.red);
  const [cyan, setCyan] = useState(init.cyan);
  const [seed, setSeed] = useState(init.seed);
  const [playing, setPlaying] = useState(() => typeof window === "undefined" || !window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  const [speed, setSpeed] = useState(1);

  const [control, setControl] = useState(false);
  const [showObs, setShowObs] = useState(false);
  const [obs, setObs] = useState<Float32Array | null>(null);
  const stage = useRef<StageHandle>(null);
  const keys = useRef({ l: false, r: false, u: false, d: false });
  const human = useRef<[number, number] | null>(null);
  const obsBuf = useRef<Float32Array | null>(null);
  const lastObs = useRef(0);
  const stageBox = useRef<HTMLDivElement>(null);
  const pitch = useRef<HTMLDivElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const [pitchFocused, setPitchFocused] = useState(false);

  const [nonce, setNonce] = useState(0);
  const spec = useMemo(() => ({ track: "pufferfootball" as const, mode: MODE, a: red, b: cyan, seed }), [red, cyan, seed]);

  const updateHuman = useCallback(() => {
    if (!control) {
      human.current = null;
      return;
    }
    const k = keys.current;
    human.current = [(k.r ? 1 : 0) - (k.l ? 1 : 0), (k.u ? 1 : 0) - (k.d ? 1 : 0)];
  }, [control]);
  useEffect(updateHuman, [updateHuman]);

  const onTick = useCallback((r: MatchRunner) => {
    if (!showObs) return;
    const now = performance.now();
    if (now - lastObs.current < 100) return;
    lastObs.current = now;
    obsBuf.current = r.env.observe(0, new Float32Array(obsSize(r.env.pps)));
    setObs(obsBuf.current);
  }, [showObs]);

  const { geom, ui, runnerRef } = useMatchLoop({ spec, playing, speed, stage, human, onTick, resetKey: nonce });

  // A new match starts a new observation stream: resample instead of showing the stale buffer.
  useEffect(() => {
    lastObs.current = 0;
    const r = runnerRef.current;
    setObs(showObs && r ? r.env.observe(0, new Float32Array(obsSize(r.env.pps))) : null);
  }, [spec, nonce, showObs, runnerRef]);

  useEffect(() => {
    const url = new URL(location.href);
    url.search = new URLSearchParams({ red, cyan, seed: String(seed) }).toString();
    history.replaceState(null, "", url);
  }, [red, cyan, seed]);


  useEffect(() => {
    // Keys are bound to the focusable pitch, not the window, so the rest of the page keeps
    // its normal keyboard behaviour. Taking control moves focus to the pitch.
    const el = pitch.current;
    if (!control || !el) return;
    const release = () => {
      keys.current = { l: false, r: false, u: false, d: false };
      updateHuman();
    };
    const down = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setControl(false);
        toggleRef.current?.focus();
        return;
      }
      const k = KEYMAP[e.key.toLowerCase()];
      if (!k) return;
      e.preventDefault();
      keys.current[k] = true;
      updateHuman();
    };
    const up = (e: KeyboardEvent) => {
      const k = KEYMAP[e.key.toLowerCase()];
      if (!k) return;
      keys.current[k] = false;
      updateHuman();
    };
    el.addEventListener("keydown", down);
    el.addEventListener("keyup", up);
    el.addEventListener("blur", release);
    el.focus({ preventScroll: true });
    return () => {
      el.removeEventListener("keydown", down);
      el.removeEventListener("keyup", up);
      el.removeEventListener("blur", release);
      release();
    };
  }, [control, updateHuman]);

  const pad = (k: "l" | "r" | "u" | "d", on: boolean) => {
    keys.current[k] = on;
    updateHuman();
  };

  const reroll = () => setSeed(1 + Math.floor(Math.random() * 999999));
  const status = ui.done ? "ft" : playing ? "live" : "paused";
  const pps = ppsForMode(MODE);

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[minmax(0,1fr)_300px] xl:grid-cols-[minmax(0,1fr)_340px]">
      <div className="min-w-0" ref={stageBox}>
        <div className="card overflow-hidden">
          <Scoreboard
            a={red}
            b={cyan}
            nameA={control ? `You + ${BOT_BY_ID[red]?.name}` : undefined}
            score={ui.score}
            tick={ui.tick}
            status={status}
            winner={ui.done ? ui.winner : -1}
          />
          <div
            ref={pitch}
            className="relative outline-none focus-visible:ring-2 focus-visible:ring-accent"
            tabIndex={control ? 0 : -1}
            aria-label={control ? "Pitch: W A S D or arrow keys drive Red 1, Escape gives control back" : undefined}
            onFocus={() => setPitchFocused(true)}
            onBlur={() => setPitchFocused(false)}
            onPointerDown={() => control && pitch.current?.focus({ preventScroll: true })}
          >
            <Stage ref={stage} geom={geom} label={`Arena: ${BOT_BY_ID[red]?.name} versus ${BOT_BY_ID[cyan]?.name}`} />
            {!ui.done && <GoalBanner events={ui.events} tick={ui.tick} a={red} b={cyan} />}
            {ui.done && (
              <div className="absolute inset-0 grid place-items-center bg-black/40 backdrop-blur-[2px]">
                <div className="text-center text-white">
                  <p className="h-display text-5xl">{ui.winner === -1 ? "Draw" : ui.winner === 0 ? (control ? "You win" : `${BOT_BY_ID[red]?.name} wins`) : `${BOT_BY_ID[cyan]?.name} wins`}</p>
                  <p className="mt-1 font-mono text-sm text-white/80">{ui.score[0]}–{ui.score[1]} · {fmtClock(ui.tick)}</p>
                  <div className="mt-4 flex justify-center gap-2">
                    <button type="button" className="btn btn-primary" onClick={reroll}>New kickoff</button>
                    <button type="button" className="btn border border-white/40 text-white hover:bg-white/10" onClick={() => setNonce((n) => n + 1)}>Replay this seed</button>
                  </div>
                </div>
              </div>
            )}
            {control && !ui.done && (
              <div className="pointer-events-none absolute left-3 top-3 rounded-md bg-black/60 px-2 py-1 text-[0.7rem] font-semibold text-white backdrop-blur">
                You are Red #1 · <span className="[@media(pointer:coarse)]:hidden">{pitchFocused ? <><span className="font-mono">WASD</span> / arrows · Esc to stop</> : "click the pitch to steer"}</span><span className="hidden [@media(pointer:coarse)]:inline">use the pad below</span>
              </div>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2 border-t border-line px-3 py-2.5">
            <button
              type="button"
              className="btn btn-primary h-9 w-11 !px-0"
              onClick={() => { if (ui.done) { setNonce((n) => n + 1); setPlaying(true); } else setPlaying((p) => !p); }}
              aria-label={ui.done ? "Play this seed again" : playing ? "Pause" : "Play"}
            >
              {playing && !ui.done ? (
                <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/></svg>
              ) : (
                <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M7 4.5v15a1 1 0 0 0 1.5.86l12-7.5a1 1 0 0 0 0-1.72l-12-7.5A1 1 0 0 0 7 4.5Z"/></svg>
              )}
            </button>
            <button type="button" className="btn btn-ghost h-9 text-xs" onClick={() => setNonce((n) => n + 1)} title="Restart with the same seed">Restart</button>
            <button
              type="button"
              aria-pressed={control}
              onClick={() => setControl((c) => !c)}
              className={`btn h-9 text-xs lg:hidden ${control ? "btn-primary" : "btn-ghost"}`}
            >
              {control ? "Playing Red #1" : "Play as Red #1"}
            </button>
            <button type="button" className="btn btn-ghost h-9 text-xs" onClick={reroll}>New kickoff</button>
            <div className="seg" role="group" aria-label="Speed">
              {[0.5, 1, 2, 4].map((s) => (
                <button key={s} type="button" aria-pressed={speed === s} onClick={() => setSpeed(s)} className="!h-7 !px-2 font-mono !text-xs">{s}×</button>
              ))}
            </div>
          </div>
        </div>

        {control && (
          <div className="mt-4 hidden select-none grid-cols-3 gap-2 [@media(pointer:coarse)]:grid" aria-label="Touch controls for Red #1">
            {([
              ["l", "⟲ Left"], ["u", "▲ Throttle"], ["r", "Right ⟳"],
              [null, ""], ["d", "▼ Brake"], [null, ""],
            ] as const).map(([k, t], i) =>
              k ? (
                <button
                  key={i}
                  type="button"
                  className="btn btn-ghost h-14 touch-none text-sm"
                  onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); pad(k, true); }}
                  onPointerUp={() => pad(k, false)}
                  onPointerCancel={() => pad(k, false)}
                >{t}</button>
              ) : <span key={i} />,
            )}
          </div>
        )}

        <div className="card mt-6 overflow-hidden">
          <button
            type="button"
            className="flex w-full items-center justify-between px-4 py-3.5 text-left hover:bg-surface-2"
            onClick={() => setShowObs((s) => !s)}
            aria-expanded={showObs}
          >
            <span>
              <span className="font-semibold">Observation inspector</span>
              <span className="ml-2 text-sm text-subtle">the submission observation vector: {obsSize(pps)} floats</span>
            </span>
            <span className="text-subtle" aria-hidden="true">{showObs ? "−" : "+"}</span>
          </button>
          {showObs && (
            <div className="border-t border-line p-4">
              <p className="mb-4 text-xs leading-relaxed text-subtle">
                Live values from <code className="font-mono">compute_observations()</code> for slot 0. Positions are normalised to [−1, 1] over the pitch and flipped for slot 1 so every policy attacks +x. Relational features are in each player's own frame.
              </p>
              <ObsInspector obs={obs} pps={pps} />
            </div>
          )}
        </div>
      </div>

      <aside className="flex flex-col gap-4">
        <div className="card p-4">
          <p className="eyebrow">Setup</p>
          <div className="mt-3 grid gap-3">
            <p className="flex items-center justify-between gap-2 text-xs">
              <span className="font-semibold text-muted">Format</span>
              <span className="chip font-mono">11v11 · full sides</span>
            </p>
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-1">
              <TeamSelect label="Red (left)" value={red} onChange={setRed} side="red" />
              <TeamSelect label="Cyan (right)" value={cyan} onChange={setCyan} side="cyan" />
            </div>
            <label className="grid gap-1.5">
              <span className="text-xs font-semibold text-muted">Seed</span>
              <span className="flex gap-2">
                <input
                  type="number"
                  min={0}
                  value={seed}
                  onChange={(e) => setSeed(Math.max(0, Number.parseInt(e.target.value || "0", 10)) >>> 0)}
                  className="h-10 w-full rounded-lg border border-line bg-surface-2 px-3 font-mono text-sm text-fg focus:border-line-strong focus:outline-none"
                />
                <button type="button" className="btn btn-ghost h-10 shrink-0 px-3" onClick={reroll} aria-label="Random seed">🎲</button>
              </span>
            </label>
          </div>
        </div>

        <div className="card p-4 text-sm">
          <p className="font-semibold">Quadruped Soccer?</p>
          <p className="mt-1 text-muted">That track runs in Isaac Sim on a GPU, not in a browser. <a className="font-semibold text-fg underline decoration-line-strong underline-offset-2" href={href("/quadruped/")}>Watch recorded Go2 matches</a>.</p>
        </div>

        <div className={`card p-4 ${control ? "!border-accent/60" : ""}`}>
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="font-semibold">Play as Red #1</p>
              <p className="mt-1 text-sm text-muted">Take over one red player; the bot keeps running the rest. Same inputs as the C env's human mode.</p>
            </div>
            <button
              type="button"
              role="switch"
              ref={toggleRef}
              aria-checked={control}
              onClick={() => { setControl((c) => !c); stageBox.current?.scrollIntoView({ block: "nearest", behavior: "smooth" }); }}
              className={`relative mt-1 h-6 w-11 shrink-0 rounded-full transition-colors ${control ? "bg-accent" : "bg-surface-3 ring-1 ring-line-strong"}`}
            >
              <span className={`absolute left-0 top-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform ${control ? "translate-x-[22px]" : "translate-x-0.5"}`} />
              <span className="sr-only">Control Red player 1</span>
            </button>
          </div>
          <p className="mt-3 hidden text-xs text-muted [@media(pointer:coarse)]:block">Use the pad under the pitch: rotate left and right, throttle and brake.</p>
          <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-xs [@media(pointer:coarse)]:hidden">
            <dt><kbd className="rounded border border-line bg-surface-2 px-1.5 font-mono">W</kbd> <kbd className="rounded border border-line bg-surface-2 px-1.5 font-mono">S</kbd></dt><dd className="text-muted">throttle forward / brake and reverse</dd>
            <dt><kbd className="rounded border border-line bg-surface-2 px-1.5 font-mono">A</kbd> <kbd className="rounded border border-line bg-surface-2 px-1.5 font-mono">D</kbd></dt><dd className="text-muted">steer left / right (turns faster at speed)</dd>
          </dl>
        </div>

        <div className="card p-4 text-sm">
          <p className="eyebrow">Matchup</p>
          {[red, cyan].map((id, i) => (
            <div key={i} className="mt-3">
              <p className="font-semibold"><span style={{ color: i === 0 ? "var(--red)" : "var(--cyan)" }}>{i === 0 ? "Red" : "Cyan"}</span> · {BOT_BY_ID[id]?.name}</p>
              <p className="mt-0.5 text-muted">{BOT_BY_ID[id]?.blurb}</p>
            </div>
          ))}
        </div>
      </aside>
    </div>
  );
}
