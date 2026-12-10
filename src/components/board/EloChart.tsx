import { useEffect, useMemo, useRef, useState } from "react";
import type { Standing } from "../../league/types";
import { botColor } from "../../lib/site";

interface Props {
  standings: Standing[];
  rounds: number;
  /** Initially highlighted ids. Defaults to the top three. */
  focus?: string[];
  height?: number;
  /** Show the 95% band for the first focused entry (team page). */
  band?: { id: string; lo: number; hi: number };
}

/** Rating after each eval round. Focused entries are coloured; the rest stay as context in grey. */
export default function EloChart({ standings, rounds, focus, height = 300, band }: Props) {
  const [sel, setSel] = useState<string[]>(focus ?? standings.filter((s) => s.id !== "random").slice(0, 3).map((s) => s.id));
  const [hover, setHover] = useState<number | null>(null);
  const [hoverId, setHoverId] = useState<string | null>(null);
  const box = useRef<SVGSVGElement>(null);
  const wrap = useRef<HTMLDivElement>(null);
  // Draw in real CSS pixels so axis text stays legible at any width.
  const [W, setW] = useState(0);
  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(280, Math.round(e.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const narrow = W > 0 && W < 520;
  const H = narrow ? Math.min(height, 240) : height;
  const m = { l: 44, r: narrow ? 14 : 112, t: 14, b: 30 };
  const iw = W - m.l - m.r;
  const ih = H - m.t - m.b;

  const values = standings.flatMap((s) => s.history.filter((v): v is number => v !== null));
  const lo = Math.floor((Math.min(...values) - 20) / 50) * 50;
  const hi = Math.ceil((Math.max(...values, band?.hi ?? 0) + 20) / 50) * 50;
  const x = (r: number) => m.l + (rounds <= 1 ? 0 : (r / (rounds - 1)) * iw);
  const y = (v: number) => m.t + ih - ((v - lo) / (hi - lo)) * ih;
  const ticks = useMemo(() => {
    const step = hi - lo > 400 ? 100 : 50;
    const out: number[] = [];
    for (let v = lo; v <= hi; v += step) out.push(v);
    return out;
  }, [lo, hi]);

  const path = (s: Standing) => {
    let d = "";
    let pen = false;
    s.history.forEach((v, r) => {
      if (v === null) { pen = false; return; }
      d += `${pen ? "L" : "M"}${x(r).toFixed(1)} ${y(v).toFixed(1)}`;
      pen = true;
    });
    return d;
  };

  const focused = standings.filter((s) => sel.includes(s.id));
  const context = standings.filter((s) => !sel.includes(s.id));
  // Direct labels at the right edge, nudged apart so they never collide.
  const labels = focused
    .map((s) => ({ s, y: y(s.history[rounds - 1] ?? s.elo) }))
    .sort((a, b) => a.y - b.y);
  for (let i = 1; i < labels.length; i++) if (labels[i].y - labels[i - 1].y < 15) labels[i].y = labels[i - 1].y + 15;

  const onMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const r = box.current!.getBoundingClientRect();
    const px = ((e.clientX - r.left) / r.width) * W;
    const k = Math.round(((px - m.l) / iw) * (rounds - 1));
    setHover(k >= 0 && k < rounds ? k : null);
  };

  const tipRows = hover === null ? [] : standings
    .map((s) => ({ s, v: s.history[hover] }))
    .filter((r): r is { s: Standing; v: number } => r.v !== null)
    .sort((a, b) => b.v - a.v);

  const toggle = (id: string) => setSel((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]));

  return (
    <div>
      <div className="mb-3 flex flex-wrap gap-1.5" role="group" aria-label="Highlight teams">
        {standings.map((s) => {
          const on = sel.includes(s.id);
          return (
            <button
              key={s.id}
              type="button"
              aria-pressed={on}
              onClick={() => toggle(s.id)}
              onMouseEnter={() => setHoverId(s.id)}
              onMouseLeave={() => setHoverId(null)}
              className={`chip cursor-pointer transition-colors ${on ? "!text-fg !border-line-strong" : "!bg-transparent hover:!text-fg"}`}
            >
              <span className="h-2 w-2 rounded-full" style={{ background: on ? botColor(s.id) : "var(--s0)" }} aria-hidden="true" />
              {s.name}
            </button>
          );
        })}
      </div>
      <div className="relative" ref={wrap} style={W ? undefined : { height: Math.min(height, 240) }}>
        {W > 0 && <svg
          ref={box}
          width={W}
          height={H}
          viewBox={`0 0 ${W} ${H}`}
          className="block max-w-full touch-pan-y select-none"
          onPointerMove={onMove}
          onPointerLeave={() => setHover(null)}
          role="img"
          aria-label={`Rating history over ${rounds} evaluation rounds. Highlighted: ${focused.map((s) => s.name).join(", ") || "none"}.`}
        >
          {ticks.map((v) => (
            <g key={v}>
              <line x1={m.l} x2={W - m.r} y1={y(v)} y2={y(v)} stroke="var(--border)" strokeWidth="1" />
              <text x={m.l - 8} y={y(v) + 4} textAnchor="end" fontSize="11" fill="var(--fg-subtle)" fontFamily="var(--font-mono)">{v}</text>
            </g>
          ))}
          {Array.from({ length: rounds }, (_, r) => (narrow && r % 3 !== 0 && r !== rounds - 1 ? null : (
            <text key={r} x={x(r)} y={H - 8} textAnchor="middle" fontSize="11" fill="var(--fg-subtle)" fontFamily="var(--font-mono)">R{r + 1}</text>
          )))}
          {band && (() => {
            const s = standings.find((t) => t.id === band.id);
            if (!s) return null;
            return <rect x={x(rounds - 1) - 5} width="10" y={y(band.hi)} height={Math.max(2, y(band.lo) - y(band.hi))} rx="5" fill={botColor(s.id)} opacity="0.25" />;
          })()}
          {context.map((s) => (
            <path key={s.id} d={path(s)} fill="none" stroke="var(--s0)" strokeWidth={hoverId === s.id ? 2 : 1.25} opacity={hoverId === s.id ? 0.9 : 0.45} strokeLinejoin="round" />
          ))}
          {focused.map((s) => (
            <g key={s.id}>
              <path d={path(s)} fill="none" stroke="var(--surface)" strokeWidth="5" strokeLinejoin="round" />
              <path d={path(s)} fill="none" stroke={botColor(s.id)} strokeWidth={hoverId === s.id ? 3 : 2} strokeLinejoin="round" strokeLinecap="round" />
            </g>
          ))}
          {!narrow && labels.map(({ s, y: ly }) => {
            const last = s.history[rounds - 1] ?? s.elo;
            return (
              <g key={s.id}>
                <circle cx={x(rounds - 1)} cy={y(last)} r="4" fill={botColor(s.id)} stroke="var(--surface)" strokeWidth="2" />
                <text x={x(rounds - 1) + 10} y={ly + 4} fontSize="12" fontWeight="600" fill="var(--fg)">{s.name}</text>
              </g>
            );
          })}
          {hover !== null && (
            <g pointerEvents="none">
              <line x1={x(hover)} x2={x(hover)} y1={m.t} y2={m.t + ih} stroke="var(--fg-subtle)" strokeDasharray="3 3" />
              {focused.map((s) => s.history[hover] !== null && (
                <circle key={s.id} cx={x(hover)} cy={y(s.history[hover]!)} r="4.5" fill={botColor(s.id)} stroke="var(--surface)" strokeWidth="2" />
              ))}
            </g>
          )}
        </svg>}
        {W > 0 && hover !== null && (
          <div
            className="card pointer-events-none absolute top-2 z-10 w-48 p-2.5 text-xs"
            style={{ left: Math.max(0, Math.min(W - 192, hover > rounds / 2 ? x(hover) - 208 : x(hover) + 16)) }}
          >
            <div className="eyebrow mb-1.5">After round {hover + 1}</div>
            {tipRows.map(({ s, v }) => (
              <div key={s.id} className={`flex items-center gap-2 py-0.5 ${sel.includes(s.id) ? "" : "opacity-60"}`}>
                <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: sel.includes(s.id) ? botColor(s.id) : "var(--s0)" }} />
                <span className="flex-1 truncate">{s.name}</span>
                <span className="font-mono tabular">{v}</span>
              </div>
            ))}
          </div>
        )}
      </div>
      <details className="mt-3 text-sm">
        <summary className="cursor-pointer text-xs font-semibold text-muted hover:text-fg">Show as table</summary>
        <div className="mt-2 overflow-x-auto">
          <table className="table-pitch text-xs">
            <thead><tr><th>Team</th>{Array.from({ length: rounds }, (_, r) => <th key={r} className="text-right">R{r + 1}</th>)}</tr></thead>
            <tbody>
              {standings.map((s) => (
                <tr key={s.id}><td className="whitespace-nowrap">{s.name}</td>{s.history.map((v, r) => <td key={r} className="text-right font-mono tabular">{v ?? "–"}</td>)}</tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  );
}
