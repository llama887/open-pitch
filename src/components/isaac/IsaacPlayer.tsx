import { useEffect, useRef, useState } from "react";
import type { IsaacData, IsaacEpisode, IsaacRecording } from "../../league/isaacTypes";
import { BASE } from "../../lib/site";
import type { CameraPreset, IsaacClip, IsaacScene } from "./isaacScene";

interface Props {
  field: IsaacData["field"];
  recording: IsaacRecording;
  episode: IsaacEpisode;
  /** Small, chrome-light version for embedding (home page). */
  compact?: boolean;
  autoplay?: boolean;
  /** Called when playback reaches the end (compact mode uses it to move on). */
  onEnd?: () => void;
}

const ROBOT_NAMES = ["Red 1", "Red 2", "Blue 1", "Blue 2"];
const fmt = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}.${Math.floor((s % 1) * 10)}`;

async function loadClip(file: string): Promise<ArrayBuffer> {
  const res = await fetch(`${BASE}/${file}`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  // The file is gzipped int16. A host may already have decoded it (Content-Encoding), so check the magic bytes.
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
    return new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
  }
  return bytes.buffer;
}

/** Plays one recorded Isaac Sim 2v2 episode in 3D. */
export default function IsaacPlayer({ field, recording, episode, compact = false, autoplay = true, onEnd }: Props) {
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const scene = useRef<IsaacScene | null>(null);
  const clip = useRef<IsaacClip | null>(null);
  const pos = useRef(0); // fractional stored frame
  const [frame, setFrame] = useState(0);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [error, setError] = useState("");
  const [playing, setPlaying] = useState(autoplay);
  const [speed, setSpeed] = useState(1);
  const [cam, setCam] = useState<CameraPreset>("broadcast");
  const [focus, setFocus] = useState<number | null>(null);
  const playingRef = useRef(playing);
  const speedRef = useRef(speed);
  const onEndRef = useRef(onEnd);
  const episodeRef = useRef(episode);
  playingRef.current = playing;
  speedRef.current = speed;
  onEndRef.current = onEnd;
  episodeRef.current = episode;

  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) setPlaying(false);
  }, []);

  // Scene: one per recording (body layout and teams are per recording).
  useEffect(() => {
    let cancelled = false;
    import("./isaacScene")
      .then(({ IsaacScene }) => {
        if (cancelled || !canvas.current) return;
        try {
          const s = new IsaacScene(canvas.current, field, recording.bodyNames, recording.teams);
          s.setTheme(document.documentElement.dataset.theme === "light");
          scene.current = s;
          const r = wrap.current!.getBoundingClientRect();
          s.resize(r.width || 640, r.height || 360);
          s.setPreset(cam);
          s.setGoalSides(episodeRef.current.redGoalSide);
        } catch {
          setState("error");
          setError("WebGL is not available in this browser, so the 3D replay can't be shown.");
        }
      })
      .catch(() => { setState("error"); setError("Could not load the 3D renderer."); });
    const onTheme = () => scene.current?.setTheme(document.documentElement.dataset.theme === "light");
    window.addEventListener("themechange", onTheme);
    return () => {
      cancelled = true;
      window.removeEventListener("themechange", onTheme);
      scene.current?.dispose();
      scene.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recording.id]);

  // Clip: per episode.
  useEffect(() => {
    let cancelled = false;
    setState("loading");
    clip.current = null;
    pos.current = 0;
    setFrame(0);
    loadClip(episode.file)
      .then(async (buf) => {
        if (cancelled) return;
        const { decodeClip } = await import("./isaacScene");
        clip.current = decodeClip(buf, recording.bodyNames.length, episode.stride);
        scene.current?.setGoalSides(episode.redGoalSide);
        setState("ready");
      })
      .catch((e) => { if (!cancelled) { setState("error"); setError(`Could not load this recording (${e.message}).`); } });
    return () => { cancelled = true; };
  }, [episode.file, episode.stride, episode.redGoalSide, recording.bodyNames.length]);

  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      const r = el.getBoundingClientRect();
      scene.current?.resize(r.width, r.height);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => { scene.current?.setPreset(cam); }, [cam]);
  useEffect(() => { scene.current?.setHighlight(focus); }, [focus]);

  // Render loop.
  useEffect(() => {
    let raf = 0;
    let last = performance.now();
    let lastUi = 0;
    let ended = false;
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      const dt = Math.max(0, Math.min(0.1, (now - last) / 1000));
      last = now;
      const c = clip.current;
      const s = scene.current;
      if (!c || !s) return;
      if (playingRef.current) {
        pos.current += (dt * speedRef.current) / c.dt;
        if (pos.current >= c.frames - 1) {
          pos.current = c.frames - 1;
          if (!ended) {
            ended = true;
            setPlaying(false);
            onEndRef.current?.();
          }
        } else ended = false;
      }
      s.render(c, pos.current, playingRef.current ? dt * speedRef.current : dt);
      if (now - lastUi > 80) {
        lastUi = now;
        setFrame(pos.current);
      }
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, []);

  const total = Math.max(1, episode.frames - 1);
  const t = frame * 0.02 * episode.stride;
  const seek = (s: number) => {
    pos.current = Math.max(0, Math.min(total, s / (0.02 * episode.stride)));
    setFrame(pos.current);
  };
  const ev = episode.events;
  const winnerColor = episode.winner === "red" ? "var(--red)" : episode.winner === "blue" ? "var(--blue)" : undefined;

  const stage = (
    <div ref={wrap} className="relative w-full overflow-hidden bg-pitch" style={{ aspectRatio: compact ? "16 / 9" : "16 / 9" }}>
      <canvas
        ref={canvas}
        className="absolute inset-0 h-full w-full touch-none"
        role="img"
        aria-label={`Isaac Sim recording: ${recording.label}, ${episode.outcome} after ${episode.seconds} seconds`}
      />
      {state === "loading" && <div className="absolute inset-0 grid place-items-center text-sm text-white/70">Loading Isaac Sim recording…</div>}
      {state === "error" && <div className="absolute inset-0 grid place-items-center p-6 text-center text-sm text-white/85">{error}</div>}
      <div className="pointer-events-none absolute left-3 top-3 flex flex-wrap gap-1.5">
        <span className="rounded-md bg-black/60 px-2 py-1 text-[0.68rem] font-semibold text-white backdrop-blur">Isaac Sim recording</span>
        {!compact && <span className="rounded-md bg-black/60 px-2 py-1 font-mono text-[0.68rem] text-white/90 backdrop-blur">{fmt(t)} / {fmt(episode.seconds)}</span>}
      </div>
      {ev.goal && t >= ev.goal.t - 0.25 && (
        <div className="pointer-events-none absolute inset-x-0 bottom-4 flex justify-center">
          <span className="h-display rounded-lg px-4 py-1.5 text-2xl text-white shadow-xl" style={{ background: ev.goal.team === "red" ? "rgba(229,72,77,0.92)" : "rgba(37,99,235,0.92)" }}>
            Goal · {ev.goal.team === "red" ? "Red" : "Blue"}
          </span>
        </div>
      )}
    </div>
  );

  if (compact) {
    return (
      <div>
        {stage}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-line px-3 py-2.5 text-xs">
          <button type="button" className="btn btn-ghost h-8 px-3" onClick={() => { if (frame >= total) seek(0); setPlaying((p) => !p || frame >= total); }} aria-label={playing ? "Pause" : "Play"}>
            {playing ? <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/></svg> : <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M7 4.5v15a1 1 0 0 0 1.5.86l12-7.5a1 1 0 0 0 0-1.72l-12-7.5A1 1 0 0 0 7 4.5Z"/></svg>}
          </button>
          <span className="min-w-0 flex-1 truncate text-muted">{recording.label}</span>
          <span className="font-semibold" style={{ color: winnerColor }}>{episode.outcome}</span>
        </div>
      </div>
    );
  }

  return (
    <div>
      {stage}
      <div className="border-t border-line px-3 pb-3 pt-3">
        {/* Event lanes: floor contact per robot (the env's floor charge), ball touches, the goal. */}
        <div className="grid gap-[3px]" aria-hidden="true">
          {[0, 1, 2, 3].map((r) => (
            <div key={r} className="relative h-1.5 rounded-full bg-surface-3">
              {ev.floor[r].map(([a, b], k) => (
                <span key={k} className="absolute inset-y-0 rounded-full" style={{ left: `${(a / episode.seconds) * 100}%`, width: `${Math.max(0.6, ((b - a) / episode.seconds) * 100)}%`, background: r < 2 ? "#e5484d" : "#3b82f6", opacity: 0.85 }} />
              ))}
              {ev.touches[r].map((s, k) => (
                <span key={`t${k}`} className="absolute top-1/2 h-2.5 w-0.5 -translate-y-1/2 bg-fg" style={{ left: `${(s / episode.seconds) * 100}%` }} />
              ))}
            </div>
          ))}
        </div>
        <input
          type="range"
          min={0}
          max={episode.seconds}
          step={0.04}
          value={Math.min(episode.seconds, t)}
          onChange={(e) => seek(+e.target.value)}
          className="mt-2 w-full accent-[var(--accent)]"
          aria-label="Recording timeline"
          aria-valuetext={`${fmt(t)} of ${fmt(episode.seconds)}`}
        />
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <button type="button" className="btn btn-primary h-9 w-11 !px-0" onClick={() => { if (frame >= total) seek(0); setPlaying((p) => !p || frame >= total); }} aria-label={playing && frame < total ? "Pause" : "Play"}>
            {playing && frame < total ? <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/></svg> : <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M7 4.5v15a1 1 0 0 0 1.5.86l12-7.5a1 1 0 0 0 0-1.72l-12-7.5A1 1 0 0 0 7 4.5Z"/></svg>}
          </button>
          <span className="font-mono text-xs tabular text-muted">{fmt(t)} / {fmt(episode.seconds)}</span>
          <div className="seg ml-auto" role="group" aria-label="Speed">
            {[0.25, 0.5, 1, 2].map((s) => (
              <button key={s} type="button" aria-pressed={speed === s} onClick={() => setSpeed(s)} className="!h-7 !px-2 font-mono !text-xs">{s}×</button>
            ))}
          </div>
          <div className="seg" role="group" aria-label="Camera">
            {(["broadcast", "top", "follow"] as CameraPreset[]).map((c) => (
              <button key={c} type="button" aria-pressed={cam === c} onClick={() => setCam(c)} className="!h-7 !px-2.5 !text-xs capitalize">{c}</button>
            ))}
          </div>
        </div>
        <p className="mt-2 text-[0.7rem] text-subtle">Lanes: red and blue bars are time with a non-foot part on the floor; ticks are ball touches. Drag to orbit the camera.</p>
      </div>

      <div className="overflow-x-auto border-t border-line">
        <table className="table-pitch min-w-[420px] text-sm">
          <caption className="sr-only">Per-robot statistics for this episode, computed with the project's own definitions</caption>
          <thead>
            <tr>
              <th className="!pl-4">Robot</th>
              <th className="text-right" title="Ball centre within 0.21 m of a link origin (team_env.py)">Ball touches</th>
              <th className="text-right" title="Tilted past 60° or a non-foot link below its height threshold (team_env.py _on_floor)">Floor time</th>
              <th className="text-right">Touchdowns</th>
              <th className="text-right !pr-4" title="Robot-robot contact force above 0 N (filtered contact sensors)">Opponent contact</th>
            </tr>
          </thead>
          <tbody>
            {episode.stats.map((s, r) => (
              <tr key={r} className={`cursor-pointer hover:bg-surface-2 ${focus === r ? "bg-surface-2" : ""}`} onMouseEnter={() => setFocus(r)} onMouseLeave={() => setFocus(null)}>
                <td className="!pl-4">
                  <span className="inline-flex items-center gap-2 font-medium">
                    <span className="h-2.5 w-2.5 rounded-full" style={{ background: r < 2 ? "#e5484d" : "#3b82f6" }} aria-hidden="true" />
                    {ROBOT_NAMES[r]}
                  </span>
                </td>
                <td className="text-right font-mono tabular">{s.ballTouches}</td>
                <td className="text-right font-mono tabular">{s.floorSeconds.toFixed(1)} s</td>
                <td className="text-right font-mono tabular">{s.floorTouchdowns}</td>
                <td className="text-right font-mono tabular !pr-4">{s.opponentContactSeconds === null ? <span className="text-subtle" title="This recording has no contact-force arrays">not recorded</span> : `${s.opponentContactSeconds.toFixed(1)} s`}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
