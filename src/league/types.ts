import type { Mode, Track } from "../sim/env";

/** League boards are PufferFootball only; the quadruped track has its own data (isaacTypes.ts). */
export type BoardId = `pufferfootball-${Mode}`;

/** Compact match record. Every match can be re-simulated from (board, a, b, seed). */
export interface MatchRow {
  id: string;
  /** Eval round. */
  r: number;
  /** Bot in slot 0 (red, left). */
  a: string;
  /** Bot in slot 1 (cyan, right). */
  b: string;
  seed: number;
  s: [number, number];
  steps: number;
  /** Goals: [tick, slot]. */
  g: [number, number][];
}

export type FormResult = "W" | "D" | "L";

export interface Standing {
  id: string;
  name: string;
  mono: string;
  hue: number;
  blurb: string;
  since: number;
  rank: number;
  prevRank: number | null;
  elo: number;
  lo: number;
  hi: number;
  games: number;
  w: number;
  d: number;
  l: number;
  gf: number;
  ga: number;
  form: FormResult[];
  /** Rating after each eval round; null before the entry joined. */
  history: (number | null)[];
  provisional: boolean;
  /** Rating gap to the next-ranked entry: 95% interval and share of bootstrap refits where this entry stays ahead. */
  gapNext: { lo: number; hi: number; p: number } | null;
  /** Robust rank range: best = 1 + teams clearly ahead, worst = N − teams clearly behind. */
  rankLo: number;
  rankHi: number;
}

export interface H2HCell {
  /** Score fraction for the row entry, 0..1. */
  score: number;
  games: number;
  /** Model-expected score from the final ratings. */
  expected: number;
}

export interface BoardSummary {
  id: BoardId;
  track: Track;
  mode: Mode;
  rounds: number;
  matches: number;
  goalsPerMatch: number;
  drawRate: number;
  timeoutRate: number;
  avgSeconds: number;
  standings: Standing[];
  h2h: Record<string, Record<string, H2HCell>>;
  recent: MatchRow[];
}

export interface LeagueData {
  generatedAt: string;
  /** sha256 prefix of the simulator, bots, rating code and this generator. */
  sourceHash: string;
  gamesPerPairPerRound: number;
  season: string;
  rounds: number;
  boards: Record<BoardId, BoardSummary>;
}
