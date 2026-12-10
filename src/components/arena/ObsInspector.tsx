interface Props {
  obs: Float32Array | null;
  pps: number;
}

interface Group {
  label: string;
  start: number;
  names: string[];
}

const PLAYER = ["x", "y", "vx", "vy", "cos h", "sin h"];
const REL = ["ball fwd", "ball side", "ball dist", "goal fwd", "goal side", "goal dist"];

/** Live view of slot 0's observation vector, grouped exactly as compute_observations() lays it out. */
export default function ObsInspector({ obs, pps }: Props) {
  // Guard against a stale buffer from before a restart.
  if (!obs || obs.length !== 9 + 18 * pps) return <p className="text-xs text-subtle">Waiting for the next tick…</p>;
  const sections: { title: string; groups: Group[] }[] = [
    { title: "Match", groups: [{ label: "Ball", start: 0, names: ["x", "y", "vx", "vy"] }, { label: "Context", start: 4, names: ["time", "our goals", "their goals", "our touches", "their touches"] }] },
  ];
  let k = 9;
  for (const [title, prefix, names] of [["Own team", "Own", PLAYER], ["Opponents", "Opp", PLAYER], ["Relational: each own player's view of ball and goal", "Rel", REL]] as const) {
    const groups: Group[] = [];
    for (let i = 0; i < pps; i++) {
      groups.push({ label: `${prefix} #${i + 1}`, start: k, names: [...names] });
      k += 6;
    }
    sections.push({ title, groups });
  }
  return (
    <div className="grid gap-6">
      {sections.map((s) => {
        const first = s.groups[0].start;
        const last = s.groups.at(-1)!;
        return (
          <section key={s.title}>
            <h3 className="mb-2 flex items-baseline justify-between gap-3 border-b border-line pb-1.5 text-xs font-semibold">
              <span>{s.title}</span>
              <span className="font-mono text-[0.65rem] font-normal text-subtle">[{first}:{last.start + last.names.length}]</span>
            </h3>
            <div className="grid gap-x-6 gap-y-3 sm:grid-cols-2 xl:grid-cols-3">
              {s.groups.map((g) => (
                <div key={g.label}>
                  <div className="mb-1 flex items-baseline justify-between">
                    <span className="text-xs font-semibold">{g.label}</span>
                    <span className="font-mono text-[0.65rem] text-subtle">[{g.start}:{g.start + g.names.length}]</span>
                  </div>
                  <div className="grid gap-[3px]">
                    {g.names.map((n, j) => {
                      const v = obs[g.start + j];
                      const w = Math.min(1, Math.abs(v)) * 50;
                      return (
                        <div key={n} className="grid grid-cols-[5.5rem_1fr_3.2rem] items-center gap-2 text-[0.7rem]">
                          <span className="truncate text-subtle">{n}</span>
                          <span className="relative h-2 rounded-full bg-surface-3">
                            <span className="absolute inset-y-0 left-1/2 w-px bg-line-strong" />
                            <span
                              className="absolute inset-y-0 rounded-full"
                              style={{ left: v >= 0 ? "50%" : `${50 - w}%`, width: `${w}%`, background: v >= 0 ? "var(--div-pos)" : "var(--div-neg)" }}
                            />
                          </span>
                          <span className="text-right font-mono tabular text-muted">{v.toFixed(2)}</span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          </section>
        );
      })}
    </div>
  );
}
