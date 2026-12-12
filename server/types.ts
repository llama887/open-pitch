export type TrackId = "puffer-grf" | "puffer-ocean" | "quadruped";

export type PolicyFormat =
  | "grf-pt"
  | "ocean-house"
  | "ocean-js"
  | "ocean-onnx"
  | "ocean-bin"
  | "quad-pt"
  | "builtin-bot";

export interface PolicyRow {
  id: string;
  track: TrackId;
  name: string;
  authors: string; // JSON array
  email: string | null;
  description: string | null;
  repo_url: string | null;
  kind: "baseline" | "submission";
  policy_format: PolicyFormat;
  control_arm: string | null;
  file_path: string | null;
  file_name: string | null;
  file_size: number | null;
  file_sha256: string | null;
  external_url: string | null;
  validation_status: "pending" | "valid" | "warning" | "failed";
  validation_json: string | null;
  status: "active" | "archived";
  created_at: string;
}

export interface ComparisonRow {
  id: string;
  batch_id: string | null;
  track: TrackId;
  policy_a_id: string;
  policy_b_id: string;
  runner: "isaac-lab" | "local-ocean" | "modal-grf" | "modal-quadruped" | "modal-ocean" | "imported";
  status: "queued" | "running" | "completed" | "failed";
  modal_call_id: string | null;
  episodes: number;
  seed: number;
  swap_sides: number;
  config_json: string | null;
  wins_a: number;
  draws: number;
  wins_b: number;
  goals_a: number;
  goals_b: number;
  score_a: number | null;
  details_json: string | null;
  logs: string | null;
  error: string | null;
  rated: number;
  created_at: string;
  started_at: string | null;
  completed_at: string | null;
}

export interface MatchRow {
  id: string;
  comparison_id: string | null;
  track: TrackId;
  policy_a_id: string;
  policy_b_id: string;
  seed: number | null;
  condition: string | null;
  goals_a: number;
  goals_b: number;
  score_a: number;
  weight: number;
  ticks: number | null;
  replay_url: string | null;
  created_at: string;
}

export interface LiveStanding {
  id: string;
  name: string;
  kind: "baseline" | "submission";
  authors: string[];
  policyFormat: PolicyFormat;
  controlArm: string | null;
  elo: number;
  lo: number;
  hi: number;
  rankLo: number;
  rankHi: number;
  games: number;
  w: number;
  d: number;
  l: number;
  gf: number;
  ga: number;
  scorePct: number;
  validationStatus: string;
  createdAt: string;
  repoUrl: string | null;
  description: string | null;
}

export interface LiveLeaderboard {
  track: TrackId;
  updatedAt: string;
  totalMatches: number;
  totalEpisodes: number;
  standings: LiveStanding[];
  unratedPolicies: {
    id: string;
    name: string;
    kind: "baseline" | "submission";
    authors: string[];
    policyFormat: PolicyFormat;
    controlArm: string | null;
    validationStatus: string;
    createdAt: string;
    description: string | null;
  }[];
  h2h: Record<string, Record<string, { score: number; games: number; w: number; d: number; l: number }>>;
}

export const TRACK_META: Record<
  TrackId,
  {
    id: TrackId;
    name: string;
    short: string;
    subtitle: string;
    defaultEpisodes: number;
    defaultConditions: string[];
    acceptedExts: string[];
    runnerDefault: ComparisonRow["runner"];
  }
> = {
  "puffer-grf": {
    id: "puffer-grf",
    name: "PufferFootball (GRF 11v11)",
    short: "GRF 11v11",
    subtitle: "Google Research Football + PufferLib self-play fork (llama887/puffer-football)",
    defaultEpisodes: 32,
    defaultConditions: ["adr:difficulty:0.5", "adr:difficulty:1.0"],
    acceptedExts: [".pt", ".pth", ".onnx"],
    runnerDefault: "modal-grf",
  },
  "puffer-ocean": {
    id: "puffer-ocean",
    name: "PufferFootball (Ocean 2D 11v11)",
    short: "Ocean 2D",
    subtitle: "PufferLib Ocean soccer.h 11v11 — instant deterministic sim & browser replays",
    defaultEpisodes: 20,
    defaultConditions: ["11v11"],
    acceptedExts: [".mjs", ".js", ".onnx", ".pt", ".bin"],
    runnerDefault: "local-ocean",
  },
  quadruped: {
    id: "quadruped",
    name: "Quadruped Soccer (Go2 2v2)",
    short: "Go2 2v2",
    subtitle: "Unitree Go2 2v2 in Isaac Sim / Isaac Lab (Chester-031/go2-kick-progress-report)",
    defaultEpisodes: 256,
    defaultConditions: ["d0.25", "d0.5", "d1", "field"],
    acceptedExts: [".pt", ".pth"],
    runnerDefault: "modal-quadruped",
  },
};
