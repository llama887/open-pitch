import { useEffect, useState } from "react";
import { CirclePlay } from "lucide-react";
import { decodeGrf, type GrfClip, type GrfRecording } from "../../league/grf";
import GrfPlayer, { clock } from "./GrfPlayer";

function condition(clip: GrfClip) {
  return (clip.condition || "").split(" (")[0].replace("adr:difficulty:", "Difficulty ").replace("adr:full", "Random starts");
}

function Episode({ clip }: { clip: GrfClip }) {
  const [recording, setRecording] = useState<GrfRecording>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/replays/grf/" + encodeURIComponent(clip.id) + ".bin", { signal: controller.signal })
      .then(async response => {
        if (!response.ok) throw Error();
        setRecording(decodeGrf(new Uint8Array(await response.arrayBuffer())));
      })
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [clip.id]);

  return <div>
    {recording ? <GrfPlayer clip={clip} recording={recording}/> :
      <div className="card grid aspect-[3/2] place-items-center text-sm text-muted" role="status">
        {failed ? "Recording unavailable. Try another episode." : "Loading recording…"}
      </div>}
    <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-2 text-sm text-muted">
      <span className="chip">{clip.id.startsWith("showcase-") && "Showcase · "}{clip.rated ? "Rated" : "Unrated"}</span>
      <span className="[overflow-wrap:anywhere]">{condition(clip)}</span>
      {clip.seed != null && <span>Seed {clip.seed}</span>}
      <a className="font-bold text-cyan hover:underline sm:ml-auto"
        href={`/compare/?track=puffer-grf&tab=diff&a=${encodeURIComponent(clip.attackerId)}&b=${encodeURIComponent(clip.defenderId)}`}>
        Head-to-head →
      </a>
    </div>
  </div>;
}

export default function GrfGallery() {
  const [clips, setClips] = useState<GrfClip[]>();
  const [selected, setSelected] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    setSelected(new URLSearchParams(location.search).get("match"));
    fetch("/api/replays/grf", { signal: controller.signal })
      .then(async response => {
        if (!response.ok) throw Error();
        setClips((await response.json()).clips);
      })
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, []);

  if (failed) return <p role="alert">Couldn’t load the match list. Reload to try again.</p>;
  if (!clips) return <p role="status">Loading episodes…</p>;
  if (!clips.length) return <p>No 11v11 episodes are available yet.</p>;
  const active = selected ? clips.find(c => c.id === selected) : clips[0];

  return <>
    <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-6 lg:grid-cols-[minmax(0,1fr)_19rem]">
      {active ? <Episode key={active.id} clip={active}/> :
        <p className="card p-6" role="alert">This match is unavailable. Choose another episode.</p>}
      <aside className="card overflow-hidden">
        <div className="flex items-center justify-between px-5 py-4">
          <h2 className="h-display text-2xl">Episodes</h2>
          <span className="chip font-mono tabular">{clips.length}</span>
        </div>
        <ol className="max-h-[32rem] overflow-y-auto">
          {clips.map(clip => <li key={clip.id} className="border-t border-line">
            <a href={clip.replayUrl} aria-current={active === clip ? "true" : undefined}
              className="flex items-center gap-3 border-l-4 border-transparent px-4 py-4 hover:bg-surface-2 aria-current:border-accent aria-current:bg-bg-sunk"
              onClick={event => {
                if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
                event.preventDefault();
                setSelected(clip.id);
                history.replaceState(null, "", clip.replayUrl);
                if (window.innerWidth < 1024) window.scrollTo(0, 0);
              }}>
              <CirclePlay size={21} aria-hidden className={active === clip ? "shrink-0 text-cyan" : "shrink-0 text-subtle"}/>
              <span className="min-w-0 flex-1 text-sm [overflow-wrap:anywhere]">
                <strong className="block">{clip.attacker}</strong>
                <span className="text-muted">vs {clip.defender}</span>
                <span className="mt-1 block text-xs text-subtle">{condition(clip)}{clip.seed != null && ` · Seed ${clip.seed}`}</span>
              </span>
              <span className="text-xs text-muted font-mono tabular">{clock(clip.ticks)}</span>
            </a>
          </li>)}
        </ol>
      </aside>
    </div>
    <div className="mt-7 border-t border-line pt-5">
      <h2 className="h-display text-2xl">Google Research Football · 11v11</h2>
      <p className="mt-2 max-w-3xl text-sm leading-relaxed text-muted">Each replay shows the first episode for a starting condition. The first team listed attacks. The clock measures simulated time. Showcase games are unrated and do not affect <a className="font-bold text-cyan hover:underline" href="/leaderboard/#grf">standings</a>.</p>
    </div>
  </>;
}
