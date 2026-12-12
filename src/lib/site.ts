/** Edit these to rebrand. Every page reads from here. */
export const SITE = {
  name: "Open Pitch",
  tagline: "AI Soccer Challenge",
  description:
    "Compete in Google Research Football 11v11 or Quadruped Go2 2v2. Submit Python functions or checkpoints, compare policies and explore real match results.",
  repo: "https://github.com/llama887/open-pitch",
  grfRepo: "https://github.com/llama887/puffer-football",
};

/** The quadruped track: the Isaac Sim / Isaac Lab Go2 project. */
export const QUAD = {
  repo: "https://github.com/Chester-031/go2-kick-progress-report",
  /**
   * Branch that holds the 2v2 code (team_env.py, eval_team.py, record_team.py) on GitHub.
   * Leave empty while it is only local: file names then render as plain text instead of dead links.
   */
  branch: "",
};
export const quadFile = (path: string) => (QUAD.branch ? `${QUAD.repo}/blob/${QUAD.branch}/${path}` : null);

export const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");
export const href = (p: string) => `${BASE}${p.startsWith("/") ? p : `/${p}`}`;

export const TRACKS = {
  quadruped: {
    id: "quadruped",
    name: "Quadruped Go2 2v2",
    short: "Go2 2v2",
    kicker: "Unitree Go2 · Isaac Sim / Isaac Lab · 2v2",
    summary:
      "Four simulated Unitree Go2 robots, two per team, on an 8 × 5 m walled pitch in Isaac Sim. Each robot runs the team policy on its own observation and outputs 12 joint targets at 50 Hz. A match is one 20-second episode decided by the first goal.",
    status: "Submissions open",
    statusTone: "live",
  },
};

/** Single canonical track metadata shared across Home, Leaderboard, Compare, and Submit. */
export type CompetitionTrackId = "puffer-grf" | "quadruped";

export const COMPETITION_TRACKS: Record<
  CompetitionTrackId,
  {
    id: CompetitionTrackId;
    label: string;
    fullName: string;
    family: string;
    shortDesc: string;
    engineNote: string;
    accept: string;
    defaultEpisodes: number;
    conditions: { id: string; label: string }[];
  }
> = {
  "puffer-grf": {
    id: "puffer-grf",
    label: "GRF 11v11",
    fullName: "Google Research Football 11v11",
    family: "PufferFootball",
    shortDesc: "Vectorized 11v11 Google Research Football with ADR scenes (llama887/puffer-football), evaluated on Modal.",
    engineNote: "Entity or Simple115 · classic or factored action heads",
    accept: ".pt,.pth,.onnx",
    defaultEpisodes: 8,
    conditions: [
      { id: "adr:difficulty:0.25", label: "Difficulty 0.25" },
      { id: "adr:difficulty:0.5", label: "Difficulty 0.50" },
      { id: "adr:difficulty:1.0", label: "Difficulty 1.00" },
      { id: "adr:full", label: "Full ADR" },
    ],
  },
  quadruped: {
    id: "quadruped",
    label: "Go2 2v2",
    fullName: "Quadruped Go2 2v2",
    family: "Quadruped Soccer",
    shortDesc: "Four simulated Unitree Go2 quadrupeds on an 8 × 5 m walled pitch in Isaac Sim / Isaac Lab.",
    engineNote: "78-float body-frame obs → 12 joint targets at 50 Hz",
    accept: ".pt,.pth",
    defaultEpisodes: 8,
    conditions: [
      { id: "d0.25", label: "Difficulty 0.25" },
      { id: "d0.5", label: "Difficulty 0.50" },
      { id: "d1", label: "Difficulty 1.00" },
      { id: "field", label: "Whole field" },
    ],
  },
};

export const COMPETITION_TRACK_LIST: CompetitionTrackId[] = ["puffer-grf", "quadruped"];
