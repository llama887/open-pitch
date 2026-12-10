import { useState } from "react";
import type { IsaacData } from "../../league/isaacTypes";
import { href } from "../../lib/site";
import IsaacPlayer from "./IsaacPlayer";

interface Props {
  data: IsaacData;
  /** [recording id, episode key] pairs to cycle through. */
  reel: [string, string][];
}

/** A looping reel of recorded Isaac Sim goals for the home page. */
export default function IsaacHighlights({ data, reel }: Props) {
  const items = reel
    .map(([r, e]) => {
      const recording = data.recordings.find((x) => x.id === r);
      const episode = recording?.episodes.find((x) => x.key === e);
      return recording && episode ? { recording, episode } : null;
    })
    .filter((x): x is NonNullable<typeof x> => x !== null);
  const [k, setK] = useState(0);
  if (!items.length) return null;
  const { recording, episode } = items[k % items.length];
  return (
    <div className="card overflow-hidden">
      <IsaacPlayer
        key={`${recording.id}/${episode.key}`}
        compact
        field={data.field}
        recording={recording}
        episode={episode}
        onEnd={() => setTimeout(() => setK((x) => x + 1), 1800)}
      />
      <div className="flex items-center justify-between border-t border-line px-3 py-2 text-xs">
        <span className="text-subtle">{k % items.length + 1} of {items.length}</span>
        <a href={href(`/quadruped/?rec=${recording.id}&ep=${episode.key}`)} className="font-semibold text-muted hover:text-fg">Open in the replay viewer →</a>
      </div>
    </div>
  );
}
