import { useRef, useState } from "react";
import type { H2HCell, Standing } from "../../league/types";
import { Crest } from "../Crest";

interface Props {
  standings: Standing[];
  h2h: Record<string, Record<string, H2HCell>>;
}

function fill(score: number) {
  // Capped so the cell text (theme foreground) keeps 4.5:1 contrast in both themes.
  const k = Math.round(Math.min(1, Math.abs(score - 0.5) * 2) * 60);
  const pole = score >= 0.5 ? "var(--div-pos)" : "var(--div-neg)";
  return `color-mix(in oklab, ${pole} ${k}%, var(--div-mid))`;
}

/**
 * Score share of the row team against the column team. Blue: row wins more; red: row loses more.
 * The grid is a single tab stop; arrow keys move between cells (roving tabindex).
 */
export default function H2HMatrix({ standings, h2h }: Props) {
  const ids = standings.map((s) => s.id);
  const [tip, setTip] = useState<{ r: number; c: number } | null>(null);
  const [cursor, setCursor] = useState<{ r: number; c: number }>({ r: 0, c: 1 });
  const cells = useRef(new Map<string, HTMLTableCellElement>());
  const name = (id: string) => standings.find((s) => s.id === id)?.name ?? id;
  // Hover previews a cell; click, tap or keyboard focus selects it, and the selection stays when the pointer leaves.
  const [picked, setPicked] = useState<{ r: number; c: number } | null>(null);
  const shown = tip ?? picked;
  const cell = shown ? h2h[ids[shown.r]]?.[ids[shown.c]] : null;

  const move = (r: number, c: number) => {
    const n = ids.length;
    r = (r + n) % n;
    c = (c + n) % n;
    if (r === c) c = (c + 1) % n; // skip the diagonal
    setCursor({ r, c });
    setPicked({ r, c });
    cells.current.get(`${r}:${c}`)?.focus();
  };

  // Hand the pairing to the match browser on the same page.
  const openPair = (r: number, c: number) => {
    const detail = { team: ids[r], opponent: ids[c] };
    // Kept on window too, in case the match browser hydrates after this click.
    (window as unknown as { __h2hPending?: typeof detail }).__h2hPending = detail;
    window.dispatchEvent(new CustomEvent("h2h-select", { detail }));
  };

  const onKey = (e: React.KeyboardEvent, r: number, c: number) => {
    const n = ids.length;
    const step: Record<string, [number, number]> = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };
    if (step[e.key]) {
      e.preventDefault();
      let [dr, dc] = step[e.key];
      let nr = r + dr, nc = c + dc;
      if (((nr % n) + n) % n === ((nc % n) + n) % n) { nr += dr; nc += dc; }
      move(nr, nc);
    } else if (e.key === "Home") { e.preventDefault(); move(r, r === 0 ? 1 : 0); }
    else if (e.key === "End") { e.preventDefault(); move(r, r === n - 1 ? n - 2 : n - 1); }
    else if (e.key === "Enter") { e.preventDefault(); openPair(r, c); }
  };

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-muted">
        <div className="flex items-center gap-2" aria-hidden="true">
          <span>Row loses</span>
          <span className="h-2.5 w-28 rounded-full" style={{ background: "linear-gradient(90deg, var(--div-neg), var(--div-mid), var(--div-pos))" }} />
          <span>Row wins</span>
        </div>
        <div className="min-h-[2.5rem] flex-1 sm:min-h-[1.25rem] sm:text-right" aria-live="polite">
          {cell && shown ? (
            <span>
              <strong className="font-semibold text-fg">{name(ids[shown.r])}</strong> vs <strong className="font-semibold text-fg">{name(ids[shown.c])}</strong>: {Math.round(cell.score * 100)}% of points over {cell.games} games · ratings predict {Math.round(cell.expected * 100)}%
              {picked && (!tip || (tip.r === picked.r && tip.c === picked.c)) && (
                <button type="button" className="ml-2 font-semibold text-fg underline decoration-line-strong underline-offset-2 hover:decoration-fg" onClick={() => openPair(picked.r, picked.c)}>
                  List these {cell.games} matches
                </button>
              )}
            </span>
          ) : (
            <span className="text-subtle"><span className="hidden sm:inline">Hover a cell, or tab in and use arrow keys,</span><span className="sm:hidden">Tap a cell</span> for the record and the rating model's prediction.</span>
          )}
        </div>
      </div>
      <div className="overflow-x-auto pb-1">
        <table
          className="border-separate border-spacing-[3px] text-xs"
          role="grid"
          aria-label="Head-to-head score share, row team against column team. Use arrow keys to move between matchups."
          onMouseLeave={() => setTip(null)}
        >
          <thead>
            <tr>
              <th className="sticky left-0 z-10 bg-surface" />
              {ids.map((c) => (
                <th key={c} scope="col" className="p-0 font-normal" title={name(c)}>
                  <div className="grid place-items-center pb-1"><Crest id={c} size={24} /><span className="sr-only">{name(c)}</span></div>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {ids.map((r, ri) => (
              <tr key={r}>
                <th scope="row" className="sticky left-0 z-10 bg-surface pr-2 text-left font-normal">
                  <div className="flex items-center gap-2 whitespace-nowrap"><Crest id={r} size={24} /><span className="hidden font-medium text-fg sm:inline">{name(r)}</span><span className="sr-only sm:hidden">{name(r)}</span></div>
                </th>
                {ids.map((c, ci) => {
                  if (ri === ci) return <td key={c} className="h-9 w-11 rounded-[5px] bg-surface-2" aria-label="Same team" />;
                  const x = h2h[r]?.[c];
                  if (!x || x.games === 0) return <td key={c} className="h-9 w-11 rounded-[5px] bg-surface-2 text-center text-subtle">–</td>;
                  const active = shown?.r === ri && shown?.c === ci;
                  return (
                    <td
                      key={c}
                      ref={(el) => { if (el) cells.current.set(`${ri}:${ci}`, el); }}
                      tabIndex={cursor.r === ri && cursor.c === ci ? 0 : -1}
                      onMouseEnter={() => setTip({ r: ri, c: ci })}
                      onClick={() => { setCursor({ r: ri, c: ci }); setPicked({ r: ri, c: ci }); }}
                      onFocus={() => { setCursor({ r: ri, c: ci }); setPicked({ r: ri, c: ci }); }}
                      onKeyDown={(e) => onKey(e, ri, ci)}
                      className={`h-9 w-11 cursor-pointer rounded-[5px] text-center font-mono tabular outline-offset-1 ${active ? "outline outline-2 outline-fg" : ""}`}
                      style={{ background: fill(x.score), color: "var(--fg)" }}
                      aria-label={`${name(r)} versus ${name(c)}: ${Math.round(x.score * 100)} percent over ${x.games} games`}
                    >
                      {Math.round(x.score * 100)}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
