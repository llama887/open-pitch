import { memo, useEffect, useState } from "react";
import { Pause, Play, RotateCcw } from "lucide-react";
import { MODES, type GrfClip, type GrfRecording } from "../../league/grf";

const ORANGE = "#ff602e";
const BLUE = "#70caff";
const INK = "#12231d";

export function clock(tick: number) {
  const seconds = Math.floor(tick / 10);
  return Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0") + "." + Math.floor(tick % 10);
}

const Markings = memo(function Markings() {
  return <>
    <defs>
      <pattern id="grass" width="180" height="680" patternUnits="userSpaceOnUse">
        <rect width="90" height="680" fill="#ffffff" opacity=".045"/>
      </pattern>
      <pattern id="net" width="7" height="7" patternUnits="userSpaceOnUse">
        <path d="M0 7V0H7" fill="none" stroke="#e0efdb" strokeWidth="2"/>
      </pattern>
    </defs>
    <rect x="-50" y="-38" width="1180" height="756" fill="#24634a"/>
    <rect width="1080" height="680" fill="url(#grass)"/>
    <g stroke="#d5ecce" strokeWidth="2.6" strokeOpacity=".76" fill="none">
      <path d="M0 0H1080V680H0Z M540 0V680"/>
      <circle cx="540" cy="340" r="91.5"/>
      <circle cx="540" cy="340" r="3.5" fill="#d5ecce"/>
      {[0, 1].map(side => <g key={side} transform={side ? "translate(1080 0) scale(-1 1)" : undefined}>
        <path d="M0 139H165V541H0 M0 248H55V432H0 M165 267A91 91 0 0 1 165 413 M14 0Q14 14 0 14 M0 666Q14 666 14 680"/>
        <circle cx="110" cy="340" r="3.5" fill="#d5ecce"/>
        <rect x="-28" y="303" width="28" height="74" fill="url(#net)" stroke="#fff" strokeWidth="4"/>
      </g>)}
    </g>
  </>;
});

function Pitch({ recording, tick }: { recording: GrfRecording; tick: number }) {
  const { frames } = recording;
  const i = Math.floor(tick);
  const current = frames[i];
  const next = frames[i + 1] ?? current;
  // A goal resets the engine to the centre spot. Freeze the last live positions
  // under the goal banner, and never interpolate across a stoppage or reset.
  const goal = current.left + current.right > 0;
  const from = goal ? frames[Math.max(i - 1, 0)] : current;
  const mix = goal || next.mode !== from.mode || next.left + next.right ? 0 : tick - i;
  const lerp = (a: number, b: number) => a + (b - a) * mix;
  const px = (x: number) => 540 * (1 + x);
  const py = (y: number) => 340 + y * 836;
  const ball = from.ball;
  const height = Math.min(8, Math.max(0, lerp(ball.z, next.ball.z)));
  return <svg viewBox="-50 -38 1180 756" className="block w-full" role="img"
    aria-label="Overhead pitch with 11 players per team. A white ring marks the ball carrier.">
    <Markings/>
    {from.players.map((p, j) => {
      const q = next.players[j];
      const owns = from.owner >= 0 && from.player >= 0 && j === from.owner * 11 + from.player;
      const x = px(lerp(p.x, q.x)), y = py(lerp(p.y, q.y));
      return <g transform={`translate(${x} ${y})`} key={j}>
        {owns && <circle r="23" stroke="white" strokeWidth="3" fill="none"/>}
        <circle cy="3" r="16" fill="#081911" opacity=".4"/>
        <circle className="max-sm:[r:18px]" r="15.5" stroke={INK} strokeWidth="2.5" fill={j < 11 ? ORANGE : BLUE}/>
        <text className="hidden sm:block" textAnchor="middle" y="5.7" fontSize="16" fontWeight="900" fill={INK}>{j % 11 + 1}</text>
      </g>;
    })}
    <g transform={`translate(${px(lerp(ball.x, next.ball.x))} ${py(lerp(ball.y, next.ball.y))})`}>
      <ellipse cy="5" rx="11" ry="7" fill="#061710" opacity=".55"/>
      <circle cy={-height * 2} r={12 + height * .7} fill="white" stroke={INK} strokeWidth="3"/>
    </g>
    {goal && <g transform="translate(540 340)">
      <rect x="-110" y="-48" width="220" height="96" fill="#191a17" rx="6"/>
      <text textAnchor="middle" fontSize="72" y="24" fill="white" fontWeight="900" fontStyle="italic"
        fontFamily="var(--font-poster)">GOAL!</text>
    </g>}
  </svg>;
}

export default function GrfPlayer({ clip, recording }: { clip: GrfClip; recording: GrfRecording }) {
  const [playing, setPlaying] = useState(false);
  const [tick, setTick] = useState(0);
  const [speed, setSpeed] = useState(1);
  const { frames, hz, attackingLeft } = recording;
  const last = frames.length - 1;
  const frame = frames[Math.floor(tick)];
  const left = attackingLeft ? clip.attacker : clip.defender;
  const right = attackingLeft ? clip.defender : clip.attacker;
  const ended = tick >= last;

  useEffect(() => {
    if (!playing || ended) return;
    let previous = performance.now();
    let handle: number;
    function advance(now: number) {
      const elapsed = Math.max(0, now - previous);
      previous = now;
      setTick(t => Math.min(last, t + elapsed * hz * speed / 1000));
      handle = requestAnimationFrame(advance);
    }
    handle = requestAnimationFrame(advance);
    return () => cancelAnimationFrame(handle);
  }, [playing, ended, last, speed, hz]);

  const toggle = () => {
    if (ended) setTick(0);
    setPlaying(ended || !playing);
  };
  const goal = frame.left + frame.right > 0;
  const status = goal ? "Goal" : MODES[frame.mode];
  const possession = frame.owner < 0 ? "Loose ball"
    : (frame.owner ? right : left) + (frame.player >= 0 ? " · #" + (frame.player + 1) : "");
  return <section className="overflow-hidden rounded-lg bg-[#1b1c19] text-[#fffef9]" aria-label="Match player">
    <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2 px-3 py-3 text-xs font-bold sm:gap-5 sm:px-6 sm:text-base">
      <div className="flex min-w-0 items-center gap-2">
        <span className="h-7 w-1.5 shrink-0 rounded-xs" style={{ background: ORANGE }}/>
        <span className="[overflow-wrap:anywhere]">{left}</span>
      </div>
      <div className="h-display whitespace-nowrap text-3xl tabular sm:text-4xl" aria-label={`Score ${frame.left} to ${frame.right}`}>
        {frame.left} <span className="text-[#abaea4]">–</span> {frame.right}
      </div>
      <div className="flex min-w-0 items-center justify-end gap-2 text-right">
        <span className="[overflow-wrap:anywhere]">{right}</span>
        <span className="h-7 w-1.5 shrink-0 rounded-xs" style={{ background: BLUE }}/>
      </div>
    </div>
    <button type="button" className="block w-full focus-visible:outline-offset-[-4px]" onClick={toggle}
      aria-label={playing && !ended ? "Pause on pitch" : "Play on pitch"}>
      <Pitch recording={recording} tick={tick}/>
    </button>
    <div className="flex items-center justify-between gap-2 px-3 pt-3 text-xs text-[#e2e2d8] sm:px-5 sm:text-sm">
      <span className="shrink-0">{ended ? "Final · " : ""}{status}</span>
      <span className="inline-flex min-w-0 items-center gap-2">
        {!ended && frame.owner >= 0 && <span className="h-2 w-2 rounded-full" style={{ background: frame.owner ? BLUE : ORANGE }}/>}
        <span className="truncate">{ended ? (goal ? (frame.left ? left : right) + " scored" : "Draw") : possession}</span>
      </span>
    </div>
    <div className="grid grid-cols-[auto_auto_1fr_auto] items-center gap-x-2 px-3 pb-3 max-[370px]:gap-x-0 max-[370px]:px-1 sm:flex sm:gap-3 sm:px-5 sm:py-3">
      <button type="button" className="btn btn-primary !w-11 !px-0" onClick={toggle}
        aria-label={ended ? "Replay episode" : playing ? "Pause" : "Play"}>
        {playing && !ended ? <Pause size={18} fill="currentColor"/> : <Play size={18} fill="currentColor"/>}
      </button>
      <button type="button" className="grid size-11 max-[370px]:w-9 place-items-center rounded-md hover:bg-white/10" aria-label="Restart episode"
        onClick={() => { setTick(0); setPlaying(false); }}><RotateCcw size={18}/></button>
      <input type="range" min={0} max={last} step={1} value={Math.floor(tick)}
        className="col-span-full row-start-1 w-full min-w-0 flex-1 cursor-pointer accent-[#ff602e]"
        aria-label="Seek in episode" aria-valuetext={clock(tick)}
        onChange={event => { setPlaying(false); setTick(event.currentTarget.valueAsNumber); }}/>
      <span className="text-center font-mono text-[.69rem] whitespace-nowrap max-[370px]:text-[.60rem] sm:text-xs">
        {clock(tick)} <span className="text-[#c9cabe]">/ {clock(last)}</span>
      </span>
      <select aria-label="Playback speed" value={speed} onChange={e => setSpeed(Number(e.target.value))}
        className="rounded-md border border-white/30 bg-[#1b1c19] px-1 text-sm font-semibold sm:px-2">
        {[0.25, 0.5, 1, 1.5, 2, 4].map(rate => <option key={rate} value={rate}>{rate}×</option>)}
      </select>
    </div>
  </section>;
}
