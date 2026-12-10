// Data for the quadruped track, imported from the Isaac Sim / Isaac Lab Go2 project by scripts/isaac/import.ts.

export interface IsaacRobotStats {
  floorTouchdowns: number;
  floorSeconds: number;
  ballTouches: number;
  /** Base-contact falls; null when the recording has no force arrays. */
  falls: number | null;
  /** Seconds in contact with an opponent; null when the recording has no robot-contact forces. */
  opponentContactSeconds: number | null;
}

export interface IsaacEpisode {
  key: string;
  /** Path under the site root to the gzipped int16 replay. */
  file: string;
  outcome: string;
  winner: "red" | "blue" | null;
  seconds: number;
  /** Stored frames (every `stride` env ticks of 0.02 s). */
  frames: number;
  stride: number;
  /** +1: red attacks the +x goal. */
  redGoalSide: number;
  attacking: "red" | "blue" | null;
  /** Start condition from the recording's caption. */
  start: string;
  stats: IsaacRobotStats[];
  events: {
    goal: { t: number; team: "red" | "blue" } | null;
    /** Per robot: [start s, end s] intervals with a non-foot part on the floor. */
    floor: [number, number][][];
    /** Per robot: times a ball touch began. */
    touches: number[][];
    falls: number[][] | null;
    contacts: { a: number; b: number; opponents: boolean; start: number; end: number }[] | null;
  };
}

export interface IsaacRecording {
  id: string;
  label: string;
  source: string;
  /** Joint control arm, when the source says which. */
  control: "position" | "velocity" | null;
  iteration: number | null;
  starts: "adr" | "field";
  defenders: "policy" | "parked" | "blind";
  note: string | null;
  /** Both teams are the same checkpoint. */
  selfPlay: boolean;
  bodyNames: string[];
  teams: number[];
  /** All episodes in the source recording, and how they ended. */
  episodeCount: number;
  outcomes: Record<string, number>;
  forcesRecorded: boolean;
  /** The subset published as replays. */
  episodes: IsaacEpisode[];
}

export interface IsaacStanding {
  name: string;
  elo: number;
  lo: number;
  hi: number;
  rankLo: number;
  rankHi: number;
  episodes: number;
  w: number;
  d: number;
  l: number;
}

export interface IsaacLadder {
  files: number;
  episodes: number;
  conditions: string[] | null;
  standings: IsaacStanding[];
  h2h: Record<string, Record<string, { score: number; episodes: number }>>;
}

export interface IsaacData {
  generatedAt: string;
  repo: string;
  field: { length: number; width: number; goalWidth: number; goalDepth: number; wallHeight: number; wallThickness: number; ballRadius: number; goalLineX: number };
  recordings: IsaacRecording[];
  /** Null until eval_team.py results are imported. */
  ladder: IsaacLadder | null;
}
