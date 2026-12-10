import { useEffect, useMemo, useState } from "react";
import type { IsaacData } from "../../league/isaacTypes";
import IsaacPlayer from "./IsaacPlayer";

interface Props {
  data: IsaacData;
}

// Text-safe team colours (theme tokens); the 3D scene uses the brighter fills.
const outcomeTone = (w: "red" | "blue" | null) => (w === "red" ? "var(--red)" : w === "blue" ? "var(--blue)" : "var(--fg-muted)");

/** Recording and episode picker around the Isaac Sim player. Deep-linkable with ?rec=&ep=. */
export default function IsaacGallery({ data }: Props) {
  const [rec, setRec] = useState(data.recordings[0]?.id ?? "");
  const [ep, setEp] = useState(data.recordings[0]?.episodes[0]?.key ?? "");

  useEffect(() => {
    const p = new URLSearchParams(location.search);
    const r = data.recordings.find((x) => x.id === p.get("rec"));
    if (r) {
      setRec(r.id);
      setEp(r.episodes.find((e) => e.key === p.get("ep"))?.key ?? r.episodes[0].key);
    }
  }, [data]);

  const recording = useMemo(() => data.recordings.find((r) => r.id === rec) ?? data.recordings[0], [data, rec]);
  const episode = recording?.episodes.find((e) => e.key === ep) ?? recording?.episodes[0];

  useEffect(() => {
    if (!recording || !episode) return;
    const u = new URL(location.href);
    u.searchParams.set("rec", recording.id);
    u.searchParams.set("ep", episode.key);
    history.replaceState(null, "", u);
  }, [recording, episode]);

  if (!recording || !episode) return <p className="card p-6 text-sm text-muted">No recordings imported yet. Run <code className="font-mono">npm run isaac</code>.</p>;

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
      <div className="card min-w-0 overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-3">
          <div className="min-w-0">
            <p className="truncate font-semibold">{recording.label}</p>
            <p className="text-xs text-subtle">
              Self-play: both teams are this checkpoint · {recording.starts === "adr" ? "ADR curriculum starts" : "whole-field starts"}
              {recording.defenders !== "policy" && ` · defenders ${recording.defenders}`}
            </p>
          </div>
          <span className="chip font-semibold" style={{ color: outcomeTone(episode.winner) }}>{episode.outcome} · {episode.seconds.toFixed(1)} s</span>
        </div>
        <IsaacPlayer field={data.field} recording={recording} episode={episode} />
        <div className="border-t border-line px-4 py-3 text-sm text-muted">
          <span className="font-semibold text-fg">Start:</span> {episode.attacking ? `${episode.attacking === "red" ? "Red" : "Blue"} attacks; ` : ""}{episode.start}.{" "}
          Red attacks the {episode.redGoalSide > 0 ? "right" : "left"} goal.
          {recording.note && <span className="mt-1 block text-xs text-subtle">{recording.note}</span>}
        </div>
      </div>

      <aside className="flex min-w-0 flex-col gap-4">
        <div className="card p-4">
          <label className="grid min-w-0 gap-1.5 text-xs font-semibold text-muted">
            Recording
            <select
              value={recording.id}
              onChange={(e) => { const r = data.recordings.find((x) => x.id === e.target.value)!; setRec(r.id); setEp(r.episodes[0].key); }}
              className="h-10 w-full min-w-0 rounded-lg border border-line bg-surface-2 px-3 text-sm font-medium text-fg focus:border-line-strong focus:outline-none"
            >
              {data.recordings.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}
            </select>
          </label>
          <p className="mt-3 text-xs text-subtle">
            {recording.episodeCount} episodes in <code className="font-mono">{recording.source}</code>:{" "}
            {Object.entries(recording.outcomes).map(([k, v]) => `${k} ${v}`).join(", ")}. {recording.episodes.length} published here.
          </p>
          <ol className="mt-3 flex flex-col gap-1" aria-label="Episodes">
            {recording.episodes.map((e) => (
              <li key={e.key}>
                <button
                  type="button"
                  aria-current={e.key === episode.key ? "true" : undefined}
                  onClick={() => setEp(e.key)}
                  className="flex w-full items-center gap-3 rounded-lg px-2.5 py-2 text-left text-sm hover:bg-surface-2 aria-[current=true]:bg-surface-2 aria-[current=true]:ring-1 aria-[current=true]:ring-line-strong"
                >
                  <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: outcomeTone(e.winner) }} aria-hidden="true" />
                  <span className="flex-1">{e.outcome}</span>
                  <span className="font-mono text-xs tabular text-muted">{e.seconds.toFixed(1)} s</span>
                </button>
              </li>
            ))}
          </ol>
        </div>
        <div className="card p-4 text-xs leading-relaxed text-muted">
          <p className="eyebrow mb-2">What you're seeing</p>
          Each robot is drawn from its 19 recorded Go2 link positions and base orientation, written by <code className="font-mono">record_team.py</code> at 50 Hz (shown at 25 Hz). Goals, floor contact and ball touches use the env's own definitions in <code className="font-mono">team_env.py</code>.
        </div>
      </aside>
    </div>
  );
}
