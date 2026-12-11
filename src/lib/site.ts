import type { Mode, Track } from "../sim/env";
import type { BoardId } from "../league/types";

/** Edit these to rebrand. Every page reads from here. */
export const SITE = {
  name: "Open Pitch",
  tagline: "Open multi-agent soccer competition & policy arena",
  description:
    "Open multi-agent soccer competition: PufferFootball (Google Research Football 11v11 & PufferLib Ocean 2D) and Unitree Go2 quadruped soccer in Isaac Sim, with direct policy submission and live head-to-head comparisons.",
  repo: "https://github.com/llama887/puffer-football",
  grfRepo: "https://github.com/llama887/puffer-football",
  /** Pinned to the upstream revision the browser port was taken from. */
  envCommit: "a652979",
  envSource: "https://github.com/PufferAI/PufferLib/blob/a652979e43645da638fe6666af8500cb8de3134f/ocean/soccer/soccer.h",
  envConfig: "https://github.com/PufferAI/PufferLib/blob/41522529d537a532019ec308f68016a967d88154/config/soccer.ini",
  pufferlib: "https://github.com/PufferAI/PufferLib",
  submitUrl: "/submit/",
  discussUrl: "",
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

export interface TrackMeta {
  id: Track;
  name: string;
  short: string;
  kicker: string;
  summary: string;
  status: string;
  statusTone: "live" | "preview";
}

export const TRACKS: Record<Track, TrackMeta> = {
  pufferfootball: {
    id: "pufferfootball",
    name: "PufferFootball",
    short: "Puffer",
    kicker: "2D · PufferLib Ocean · C · 11v11",
    summary:
      "Top-down soccer written in C on PufferLib Ocean, played with full sides: eleven a team. One policy steers all eleven with discrete steer and throttle; a match is first to 2 goals or 3000 ticks. Written in C for PufferLib's native trainer, with self-play built in.",
    status: "Submissions open",
    statusTone: "live",
  },
  quadruped: {
    id: "quadruped",
    name: "Quadruped Soccer",
    short: "Quadruped",
    kicker: "Unitree Go2 · Isaac Sim / Isaac Lab · 2v2",
    summary:
      "Four simulated Unitree Go2 robots, two per team, on an 8 × 5 m walled pitch in Isaac Sim. Each robot runs the team policy on its own observation and outputs 12 joint targets at 50 Hz. A match is one 20-second episode decided by the first goal.",
    status: "Submissions open",
    statusTone: "live",
  },
};

/** PufferFootball is played 11v11 only. */
export const MODES: Mode[] = ["11v11"];
export const PF_MODE: Mode = "11v11";
export const TRACK_IDS: Track[] = ["pufferfootball", "quadruped"];
/** Tracks rated by the house-bot league (the quadruped ladder comes from eval_team.py results). */
export const LEAGUE_TRACKS: Track[] = ["pufferfootball"];

/** Single canonical track metadata shared across Home, Leaderboard, Compare, and Submit. */
export type CompetitionTrackId = "puffer-ocean" | "puffer-grf" | "quadruped";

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
  "puffer-ocean": {
    id: "puffer-ocean",
    label: "11v11 · Ocean",
    fullName: "Ocean 2D 11v11",
    family: "PufferFootball",
    shortDesc: "Fast top-down 11v11 soccer from PufferLib Ocean — runs deterministically in-browser and on the server.",
    engineNote: "207-float obs → 22 discrete actions (steer + throttle per player)",
    accept: ".mjs,.js,.onnx,.pt,.bin",
    defaultEpisodes: 16,
    conditions: [{ id: "11v11", label: "Standard 11v11" }],
  },
  "puffer-grf": {
    id: "puffer-grf",
    label: "11v11 · GRF",
    fullName: "Google Research Football 11v11",
    family: "PufferFootball",
    shortDesc: "Vectorized 11v11 Google Research Football with ADR scenes (llama887/puffer-football), evaluated on Modal.",
    engineNote: "Entity or Simple115 obs → 19 discrete actions per player",
    accept: ".pt,.pth,.onnx",
    defaultEpisodes: 32,
    conditions: [
      { id: "adr:difficulty:0.25", label: "Difficulty 0.25" },
      { id: "adr:difficulty:0.5", label: "Difficulty 0.50" },
      { id: "adr:difficulty:1.0", label: "Difficulty 1.00" },
      { id: "adr:full", label: "Full ADR" },
    ],
  },
  quadruped: {
    id: "quadruped",
    label: "2v2 · Go2 robots",
    fullName: "Quadruped Go2 2v2",
    family: "Quadruped Soccer",
    shortDesc: "Four simulated Unitree Go2 quadrupeds on an 8 × 5 m walled pitch in Isaac Sim / Isaac Lab.",
    engineNote: "78-float body-frame obs → 12 joint targets at 50 Hz",
    accept: ".pt,.pth",
    defaultEpisodes: 256,
    conditions: [
      { id: "d0.25", label: "Difficulty 0.25" },
      { id: "d0.5", label: "Difficulty 0.50" },
      { id: "d1", label: "Difficulty 1.00" },
      { id: "field", label: "Whole field" },
    ],
  },
};

export const COMPETITION_TRACK_LIST: CompetitionTrackId[] = ["puffer-grf", "puffer-ocean", "quadruped"];

export const boardId = (t: Track, m: Mode) => `${t}-${m}` as BoardId;
export const boardHref = (t: Track, m: Mode) => (t === "quadruped" ? href("/quadruped/") : href(`/leaderboard/${t}/${m}/`));
export const teamHref = (id: string, t?: Track, m?: Mode) =>
  href(`/teams/${id}/`) + (t && m ? `?board=${t}-${m}` : "");
export const replayHref = (board: BoardId, matchId: string) => href(`/replay/?board=${board}&m=${matchId}`);

/** Fixed identity colour per bot (validated categorical order). Colour follows the entity everywhere. */
export const BOT_SLOT: Record<string, number> = {
  "zonal-v2": 1,
  striker: 2,
  "keeper-striker": 3,
  zonal: 4,
  swarm: 5,
  wall: 6,
  counter: 7,
  bully: 8,
  random: 0,
};
export const botColor = (id: string) => `var(--s${BOT_SLOT[id] ?? 0})`;

export const fmtSigned = (n: number) => (n > 0 ? `+${n}` : n < 0 ? `−${Math.abs(n)}` : "±0");
export const fmtClock = (ticks: number, dt = 0.05) => {
  const s = Math.floor(ticks * dt);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};
