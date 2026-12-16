import { Goal, Bot } from "lucide-react";
import { COMPETITION_TRACK_LIST, type CompetitionTrackId } from "../lib/site";

export const tracks = {
  "puffer-grf": { name:"Google Research Football", short:"GRF", size:"11v11", icon:Goal, hash:"grf", description:"Control an 11-player team against built-in bots and other policies in the Google Research Football engine." },
  quadruped: { name:"Quadruped Go2", short:"Go2", size:"2v2", icon:Bot, hash:"quadruped", description:"Control four-legged robots on a small pitch with full-body physics in Isaac Sim." },
};
export function TrackIcon({id}:{id:CompetitionTrackId}) {
  const Icon = tracks[id].icon;
  return <span className={"track-art "+id}><Icon size={25} strokeWidth={2.3} aria-hidden /></span>;
}
export default function Tracks({track,onChange}:{track:CompetitionTrackId;onChange:(id:CompetitionTrackId)=>void}) {
  return <div className="track-picker" role="group" aria-label="Competition track">
    {COMPETITION_TRACK_LIST.map(id=><button key={id} type="button" aria-pressed={id===track} onClick={()=>onChange(id)}>
      <TrackIcon id={id}/><span className="sm:text-left"><span className="hidden lg:inline">{tracks[id].name}</span><span className="lg:hidden">{tracks[id].short}</span><small>{tracks[id].size}</small></span>
    </button>)}
  </div>;
}
