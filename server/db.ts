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

  // 2. Seed PufferFootball GRF (llama887/puffer-football) built-in scripted/engine opponents ONLY (zero invented matches)
  const grfBaselines = [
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
      name: "GRF Random",
      description: "Uniform random actions over the 19-action GRF action set.",
      control_arm: "random",
      policy_format: "builtin-bot",
    },
    {
      id: "grf-idle",
      name: "GRF Idle",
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
      JSON.stringify(["Built-in AI"]),
      null,
      b.description,
      "https://github.com/llama887/puffer-football",
      "baseline",
      b.policy_format,
      b.control_arm,
      "valid",
      JSON.stringify({ ok: true, spec: b.control_arm, obs_dim: 115, act_dim: 19 }),
      now,
    );
  }

  // Clean up any legacy synthetic seed matches, smoke tests, and E2E preview runs so only real evaluations appear
  db.exec(`
    DELETE FROM matches WHERE id LIKE 'seed-grf-%' OR id LIKE 'seed-quad-%';
    DELETE FROM matches WHERE comparison_id = 'cmp-2342e7e2';
    DELETE FROM comparisons WHERE id = 'cmp-2342e7e2';
    DELETE FROM matches WHERE comparison_id IN (
      SELECT id FROM comparisons
      WHERE COALESCE(modal_call_id, '') LIKE 'sim-%'
         OR COALESCE(details_json, '') LIKE '%"simulated":true%'
         OR policy_a_id LIKE '%-e2e-check-%'
         OR policy_b_id LIKE '%-e2e-check-%'
    );
    DELETE FROM comparisons
      WHERE COALESCE(modal_call_id, '') LIKE 'sim-%'
         OR COALESCE(details_json, '') LIKE '%"simulated":true%'
         OR policy_a_id LIKE '%-e2e-check-%'
         OR policy_b_id LIKE '%-e2e-check-%';
    DELETE FROM matches WHERE policy_a_id IN ('grf-adr-selfplay-v2', 'grf-baseline-ppo-v1')
      OR policy_b_id IN ('grf-adr-selfplay-v2', 'grf-baseline-ppo-v1');
    DELETE FROM comparisons WHERE policy_a_id IN ('grf-adr-selfplay-v2', 'grf-baseline-ppo-v1')
      OR policy_b_id IN ('grf-adr-selfplay-v2', 'grf-baseline-ppo-v1');
    DELETE FROM policies WHERE id LIKE '%-e2e-check-%';
    DELETE FROM policies WHERE id IN (
      'grf-adr-selfplay-v2', 'grf-baseline-ppo-v1',
      'quad-pilot2-velocity-it32500', 'quad-pilot9-velocity-it9600',
      'quad-pilot3-position-it11400', 'quad-pilot8-velocity-it9400',
      'quad-pilot8-position-it10000'
    ) AND id NOT IN (SELECT policy_a_id FROM matches UNION SELECT policy_b_id FROM matches);
  `);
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

/** Only verified real matches (seed-ocean, imported eval JSONs, live Modal runs) — excludes simulated preview runs. */
export function getRatedMatchesByTrack(track: TrackId): MatchRow[] {
  return db
    .prepare(`
      SELECT m.*
      FROM matches m
      LEFT JOIN comparisons c ON m.comparison_id = c.id
      WHERE m.track = ?
        AND (
          c.id IS NULL
          OR (
            c.rated = 1
            AND COALESCE(c.modal_call_id, '') NOT LIKE 'sim-%'
            AND COALESCE(c.details_json, '') NOT LIKE '%"simulated":true%'
          )
        )
      ORDER BY m.created_at DESC
    `)
    .all(track) as unknown as MatchRow[];
}
