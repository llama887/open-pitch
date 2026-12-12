import { useEffect, useState } from "react";
import { COMPETITION_TRACK_LIST, type CompetitionTrackId } from "../../lib/site";
import Tracks, { tracks } from "../Tracks";
import LiveLadderPanel from "./LiveLadderPanel";

const guides = {
  "puffer-grf": ["Google Research Football", "11 players per side. The attacking policy plays a built-in bot or another checkpoint from a series of starting positions.", "Football source ↗", "https://github.com/llama887/puffer-football"],
  "puffer-ocean": ["Ocean 2D", "11 players per side. First to two goals wins. If time runs out after 150 seconds, the team ahead wins.", "Open the arena →", "/arena/"],
  quadruped: ["Quadruped Go2", "Two robots per side. Tests include attacking, defending and whole-field starts in Isaac Sim at 50 Hz.", "Watch 3D replays →", "/quadruped/#replays"],
};
export default function Standings() {
  const [track,setTrack] = useState<CompetitionTrackId>("puffer-grf");
  useEffect(() => {
    const update = () => setTrack(COMPETITION_TRACK_LIST.find(id => "#"+tracks[id].hash === location.hash) || "puffer-grf");
    update();
    window.addEventListener("hashchange",update);
    return () => window.removeEventListener("hashchange",update);
  },[]);
  const [name,description,link,url] = guides[track];
  return <>
    <Tracks track={track} onChange={id=>{location.hash=tracks[id].hash}} />
    <div className="mt-6 grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[minmax(0,1fr)_17rem]">
      <LiveLadderPanel key={track} track={track} title="Rankings" fullTableHref={track==="puffer-ocean"?"/leaderboard/pufferfootball/11v11/":track==="quadruped"?"/quadruped/":undefined}/>
      <aside className="card self-start p-6 lg:sticky lg:top-24">
        <h2 className="h-display text-2xl">{name}</h2>
        <p className="my-3 text-sm text-muted leading-relaxed">{description}</p>
        <a href={url} className="font-bold text-cyan text-sm">{link}</a>
        <hr className="border-line my-5"/>
        <h3 className="font-bold">How scores work</h3>
        <p className="text-sm leading-relaxed text-muted mt-2 mb-5">A win earns one point and a draw earns half. Elo adjusts for opponent strength. The range shows a 95% confidence interval. Only rated matches count.</p>
        <a href={"/compare/?track="+track+"&tab=diff"} className="btn btn-ghost w-full">Compare policies →</a>
      </aside>
    </div>
  </>;
}
