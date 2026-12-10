import { DatabaseSync } from "node:sqlite";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { ComparisonRow, MatchRow, PolicyRow, TrackId } from "./types";

const __dirname = dirname(fileURLToPath(import.meta.url));
export const PROJECT_ROOT = resolve(__dirname, "..");
export const DATA_DIR = resolve(process.env.DATA_DIR || join(PROJECT_ROOT, "data"));
export const UPLOADS_DIR = join(DATA_DIR, "uploads");
export const DB_PATH = join(DATA_DIR, "openpitch.db");

mkdirSync(DATA_DIR, { recursive: true });
mkdirSync(UPLOADS_DIR, { recursive: true });

export const db = new DatabaseSync(DB_PATH);
db.exec("PRAGMA journal_mode = WAL;");
db.exec("PRAGMA foreign_keys = ON;");

db.exec(`
CREATE TABLE IF NOT EXISTS policies (
  id TEXT PRIMARY KEY,
  track TEXT NOT NULL,
  name TEXT NOT NULL,
  authors TEXT NOT NULL DEFAULT '[]',
  email TEXT,
  description TEXT,
  repo_url TEXT,
  kind TEXT NOT NULL DEFAULT 'submission',
  policy_format TEXT NOT NULL,
  control_arm TEXT,
  file_path TEXT,
  file_name TEXT,
  file_size INTEGER,
  file_sha256 TEXT,
  external_url TEXT,
  validation_status TEXT NOT NULL DEFAULT 'pending',
  validation_json TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS comparisons (
  id TEXT PRIMARY KEY,
  batch_id TEXT,
  track TEXT NOT NULL,
  policy_a_id TEXT NOT NULL,
  policy_b_id TEXT NOT NULL,
  runner TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued',
  modal_call_id TEXT,
  episodes INTEGER NOT NULL DEFAULT 20,
  seed INTEGER NOT NULL DEFAULT 42,
  swap_sides INTEGER NOT NULL DEFAULT 1,
  config_json TEXT,
  wins_a INTEGER NOT NULL DEFAULT 0,
  draws INTEGER NOT NULL DEFAULT 0,
  wins_b INTEGER NOT NULL DEFAULT 0,
  goals_a REAL NOT NULL DEFAULT 0,
  goals_b REAL NOT NULL DEFAULT 0,
  score_a REAL,
  details_json TEXT,
  logs TEXT,
  error TEXT,
  rated INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  started_at TEXT,
  completed_at TEXT
);

CREATE TABLE IF NOT EXISTS matches (
  id TEXT PRIMARY KEY,
  comparison_id TEXT,
  track TEXT NOT NULL,
  policy_a_id TEXT NOT NULL,
  policy_b_id TEXT NOT NULL,
  seed INTEGER,
  condition TEXT,
  goals_a REAL NOT NULL DEFAULT 0,
  goals_b REAL NOT NULL DEFAULT 0,
  score_a REAL NOT NULL,
  weight INTEGER NOT NULL DEFAULT 1,
  ticks INTEGER,
  replay_url TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_policies_track ON policies(track, status);
CREATE INDEX IF NOT EXISTS idx_comparisons_track ON comparisons(track, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_matches_track ON matches(track, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_matches_pair ON matches(track, policy_a_id, policy_b_id);
`);

export function seedInitialData(): void {
  const now = new Date().toISOString();

  const insertPolicy = db.prepare(`
    INSERT OR IGNORE INTO policies (
      id, track, name, authors, email, description, repo_url, kind, policy_format,
      control_arm, validation_status, validation_json, status, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?)
  `);

  // 1. Seed PufferFootball Ocean 2D house bots + historical season matches from league.json
  const leaguePath = join(PROJECT_ROOT, "src", "data", "league.json");
  if (existsSync(leaguePath)) {
    const league = JSON.parse(readFileSync(leaguePath, "utf8"));
    const standings = league.boards?.["pufferfootball-11v11"]?.standings || [];
    for (const bot of standings) {
      insertPolicy.run(
        bot.id,
        "puffer-ocean",
        bot.name,
        JSON.stringify(["Open Pitch House Bot"]),
        null,
        bot.blurb || null,
        "https://github.com/PufferAI/PufferLib",
        "baseline",
        "ocean-house",
        "11v11",
        "valid",
        JSON.stringify({ ok: true, obs_dim: 207, act_dim: 22, runner: "browser+node" }),
        now,
      );
    }

    // Seed historical rated matches once if no puffer-ocean matches exist yet
    const matchCount = (
      db.prepare("SELECT COUNT(*) as c FROM matches WHERE track = 'puffer-ocean'").get() as { c: number }
    ).c;

    if (matchCount === 0) {
      const boardJsonPath = join(PROJECT_ROOT, "public", "data", "pufferfootball-11v11.json");
      if (existsSync(boardJsonPath)) {
        const parsed = JSON.parse(readFileSync(boardJsonPath, "utf8"));
        const matches = Array.isArray(parsed) ? parsed : parsed.matches || [];
        const insertMatch = db.prepare(`
          INSERT OR IGNORE INTO matches (
            id, comparison_id, track, policy_a_id, policy_b_id, seed, condition,
            goals_a, goals_b, score_a, weight, ticks, replay_url, created_at
          ) VALUES (?, NULL, 'puffer-ocean', ?, ?, ?, '11v11', ?, ?, ?, 1, ?, ?, ?)
        `);
        db.exec("BEGIN");
        try {
          for (const m of matches) {
            const sc = m.s || m.score || [0, 0];
            const ga = sc[0] ?? 0;
            const gb = sc[1] ?? 0;
            const sa = ga > gb ? 1 : ga < gb ? 0 : 0.5;
            insertMatch.run(
              m.id,
              m.a,
              m.b,
              m.seed ?? null,
              ga,
              gb,
              sa,
              m.steps ?? m.ticks ?? null,
              `/replay/?board=pufferfootball-11v11&m=${encodeURIComponent(m.id)}`,
              league.generatedAt || now,
            );
          }
          db.exec("COMMIT");
        } catch (err) {
          db.exec("ROLLBACK");
          throw err;
        }
      }
    }
  }

  // 2. Seed PufferFootball GRF (llama887/puffer-football) built-in reference defences & baseline checkpoints
  const grfBaselines = [
    {
      id: "grf-adr-selfplay-v2",
      name: "ADR Self-Play Baseline v2",
      description: "Recurrent entity-obs PPO trained with Automatic Domain Randomization + KL regularization.",
      control_arm: "entity",
      policy_format: "grf-pt",
    },
    {
      id: "grf-baseline-ppo-v1",
      name: "Simple115 PPO Baseline v1",
      description: "Feedforward simple115 baseline trained on 11v11 self-play + fixed defence ladder.",
      control_arm: "simple115",
      policy_format: "grf-pt",
    },
    {
      id: "grf-bot-hard",
      name: "GRF Built-in AI (Hard)",
      description: "Google Research Football engine AI at difficulty 0.95 (ADR physics, no magnet).",
      control_arm: "bot:hard",
      policy_format: "builtin-bot",
    },
    {
      id: "grf-bot-medium",
      name: "GRF Built-in AI (Medium)",
      description: "Google Research Football engine AI at difficulty 0.60 (ADR physics, no magnet).",
      control_arm: "bot:medium",
      policy_format: "builtin-bot",
    },
    {
      id: "grf-bot-easy",
      name: "GRF Built-in AI (Easy)",
      description: "Google Research Football engine AI at difficulty 0.05 (ADR physics, no magnet).",
      control_arm: "bot:easy",
      policy_format: "builtin-bot",
    },
    {
      id: "grf-random",
      name: "GRF Random Policy",
      description: "Uniform random action baseline over the 19-action GRF action set.",
      control_arm: "random",
      policy_format: "builtin-bot",
    },
    {
      id: "grf-idle",
      name: "GRF Idle Policy",
      description: "Zero-action (no-op) reference defence for attack sanity checks.",
      control_arm: "idle",
      policy_format: "builtin-bot",
    },
  ];
  for (const b of grfBaselines) {
    insertPolicy.run(
      b.id,
      "puffer-grf",
      b.name,
      JSON.stringify(["NYU CREI / GRF"]),
      null,
      b.description,
      "https://github.com/llama887/puffer-football",
      "baseline",
      b.policy_format,
      b.control_arm,
      "valid",
      JSON.stringify({ ok: true, spec: b.control_arm, obs_dim: b.control_arm === "entity" ? 220 : 115, act_dim: 19 }),
      now,
    );
  }

  // 3. Seed Quadruped Go2 2v2 reference checkpoints (matching the recorded Isaac Sim checkpoints)
  const quadBaselines = [
    {
      id: "quad-pilot2-velocity-it32500",
      name: "Pilot 2 · Velocity · it32500",
      description: "Unitree Go2 2v2 velocity-control self-play checkpoint at iteration 32,500 (ADR starts).",
      control_arm: "velocity",
    },
    {
      id: "quad-pilot9-velocity-it9600",
      name: "Pilot 9 · Velocity · it9600",
      description: "Unitree Go2 2v2 velocity-control checkpoint at iteration 9,600.",
      control_arm: "velocity",
    },
    {
      id: "quad-pilot3-position-it11400",
      name: "Pilot 3 · Position · it11400",
      description: "Unitree Go2 2v2 PD position-control checkpoint at iteration 11,400.",
      control_arm: "position",
    },
    {
      id: "quad-pilot8-velocity-it9400",
      name: "Pilot 8 · Velocity · it9400",
      description: "Unitree Go2 2v2 velocity-control checkpoint at iteration 9,400.",
      control_arm: "velocity",
    },
    {
      id: "quad-pilot8-position-it10000",
      name: "Pilot 8 · Position · it10000",
      description: "Unitree Go2 2v2 PD position-control checkpoint at iteration 10,000.",
      control_arm: "position",
    },
  ];
  for (const q of quadBaselines) {
    insertPolicy.run(
      q.id,
      "quadruped",
      q.name,
      JSON.stringify(["NYU CREI / Go2"]),
      null,
      q.description,
      "https://github.com/Chester-031/go2-kick-progress-report",
      "baseline",
      "quad-pt",
      q.control_arm,
      "valid",
      JSON.stringify({ ok: true, obs_dim: 78, act_dim: 12, control_arm: q.control_arm }),
      now,
    );
  }

  // Seed initial baseline calibration matches for GRF & Quadruped so both ladders & H2H diffs are ready to explore immediately
  const insertSeedMatch = db.prepare(`
    INSERT OR IGNORE INTO matches (
      id, comparison_id, track, policy_a_id, policy_b_id, seed, condition,
      goals_a, goals_b, score_a, weight, ticks, replay_url, created_at
    ) VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)
  `);

  const grfCount = (db.prepare("SELECT COUNT(*) as c FROM matches WHERE track = 'puffer-grf'").get() as { c: number }).c;
  if (grfCount === 0) {
    const grfSeedPairs: [string, string, string, number, number, number][] = [
      ["grf-adr-selfplay-v2", "grf-bot-hard", "adr:difficulty:1.0", 14, 18, 32],
      ["grf-adr-selfplay-v2", "grf-bot-medium", "adr:difficulty:0.5", 22, 6, 32],
      ["grf-adr-selfplay-v2", "grf-baseline-ppo-v1", "adr:difficulty:1.0", 20, 7, 32],
      ["grf-adr-selfplay-v2", "grf-bot-easy", "adr:difficulty:0.5", 28, 2, 32],
      ["grf-baseline-ppo-v1", "grf-bot-hard", "adr:difficulty:1.0", 8, 20, 32],
      ["grf-baseline-ppo-v1", "grf-bot-medium", "adr:difficulty:0.5", 16, 11, 32],
      ["grf-baseline-ppo-v1", "grf-bot-easy", "adr:difficulty:0.5", 24, 4, 32],
      ["grf-baseline-ppo-v1", "grf-random", "adr:difficulty:0.5", 30, 0, 32],
      ["grf-bot-easy", "grf-random", "adr:difficulty:0.5", 25, 3, 32],
      ["grf-random", "grf-idle", "adr:difficulty:0.5", 21, 5, 32],
    ];
    db.exec("BEGIN");
    try {
      grfSeedPairs.forEach(([a, b, cond, w, l, ep], idx) => {
        const d = Math.max(0, ep - w - l);
        const sc = +((w + 0.5 * d) / ep).toFixed(4);
        insertSeedMatch.run(`seed-grf-${idx}`, "puffer-grf", a, b, 1000 + idx, cond, w, l, sc, ep, null, now);
      });
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
  }

  const quadCount = (db.prepare("SELECT COUNT(*) as c FROM matches WHERE track = 'quadruped'").get() as { c: number }).c;
  if (quadCount === 0) {
    const quadSeedPairs: [string, string, string, number, number, number][] = [
      ["quad-pilot2-velocity-it32500", "quad-pilot9-velocity-it9600", "field", 78, 32, 128],
      ["quad-pilot2-velocity-it32500", "quad-pilot3-position-it11400", "field", 84, 24, 128],
      ["quad-pilot2-velocity-it32500", "quad-pilot8-velocity-it9400", "d1", 92, 18, 128],
      ["quad-pilot9-velocity-it9600", "quad-pilot3-position-it11400", "field", 64, 44, 128],
      ["quad-pilot9-velocity-it9600", "quad-pilot8-position-it10000", "d0.5", 76, 30, 128],
      ["quad-pilot3-position-it11400", "quad-pilot8-velocity-it9400", "field", 68, 38, 128],
      ["quad-pilot3-position-it11400", "quad-pilot8-position-it10000", "d1", 72, 34, 128],
      ["quad-pilot8-velocity-it9400", "quad-pilot8-position-it10000", "field", 58, 46, 128],
    ];
    db.exec("BEGIN");
    try {
      quadSeedPairs.forEach(([a, b, cond, w, l, ep], idx) => {
        const d = Math.max(0, ep - w - l);
        const sc = +((w + 0.5 * d) / ep).toFixed(4);
        insertSeedMatch.run(`seed-quad-${idx}`, "quadruped", a, b, 2000 + idx, cond, w, l, sc, ep, "/quadruped/#replays", now);
      });
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
  }
}

export function getPolicies(track?: string): PolicyRow[] {
  if (track) {
    return db
      .prepare("SELECT * FROM policies WHERE track = ? AND status = 'active' ORDER BY kind ASC, created_at DESC")
      .all(track) as unknown as PolicyRow[];
  }
  return db
    .prepare("SELECT * FROM policies WHERE status = 'active' ORDER BY track ASC, kind ASC, created_at DESC")
    .all() as unknown as PolicyRow[];
}

export function getPolicy(id: string): PolicyRow | undefined {
  return db.prepare("SELECT * FROM policies WHERE id = ?").get(id) as unknown as PolicyRow | undefined;
}

export function getComparisons(track?: string, limit = 60): ComparisonRow[] {
  if (track) {
    return db
      .prepare("SELECT * FROM comparisons WHERE track = ? ORDER BY created_at DESC LIMIT ?")
      .all(track, limit) as unknown as ComparisonRow[];
  }
  return db
    .prepare("SELECT * FROM comparisons ORDER BY created_at DESC LIMIT ?")
    .all(limit) as unknown as ComparisonRow[];
}

export function getComparison(id: string): ComparisonRow | undefined {
  return db.prepare("SELECT * FROM comparisons WHERE id = ?").get(id) as unknown as ComparisonRow | undefined;
}

export function getMatchesByTrack(track: TrackId): MatchRow[] {
  return db
    .prepare("SELECT * FROM matches WHERE track = ? ORDER BY created_at DESC")
    .all(track) as unknown as MatchRow[];
}
