import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import { db } from "./db";
import { saveGrfReplay } from "./grfReplays";
import type { TrackId } from "./types";

function slugify(input: string): string {
  return (
    input
      .toLowerCase()
      .replace(/\.pt$/i, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48) || `policy-${randomUUID().slice(0, 6)}`
  );
}

function cleanCheckpointName(raw: string): string {
  const norm = raw.replace(/\\/g, "/");
  const parts = norm.split("/").filter(Boolean);
  const base = basename(norm).replace(/\.(pt|pth|onnx|bin)$/i, "");
  // For paths like .../magstd05-56k/seed83003/run1/model_iteration_56000.pt, keep the informative arm + seed
  if (/^model_iteration_\d+$/i.test(base) && parts.length >= 4) {
    const iter = base.replace(/^model_iteration_/i, "");
    const seed = parts[parts.length - 3];
    const arm = parts[parts.length - 4];
    return `${arm} (${seed} · it${iter})`;
  }
  return base;
}

function ensurePolicy(opts: {
  id: string;
  track: TrackId;
  name: string;
  controlArm?: string | null;
  policyFormat: string;
  kind?: "baseline" | "submission";
}): string {
  const existing = db.prepare("SELECT id FROM policies WHERE id = ?").get(opts.id) as { id: string } | undefined;
  if (existing) return existing.id;
  db.prepare(`
    INSERT INTO policies (
      id, track, name, authors, description, kind, policy_format, control_arm,
      validation_status, status, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'valid', 'active', ?)
  `).run(
    opts.id,
    opts.track,
    opts.name,
    JSON.stringify(["Imported"]),
    `Imported from evaluation JSON (${opts.track})`,
    opts.kind || "submission",
    opts.policyFormat,
    opts.controlArm ?? null,
    new Date().toISOString(),
  );
  return opts.id;
}

export function importEvalJson(
  payload: any,
  opts?: { showcaseSeed?: number; archive?: { id: string; createdAt: string }; trackHint?: TrackId; policyAName?: string; policyBName?: string; controlArm?: string },
): { comparisonId: string; track: TrackId; policyA: string; policyB: string; episodes: number; summary: string } {
  const now = opts?.archive?.createdAt ?? new Date().toISOString();
  const comparisonId = opts?.archive?.id ?? `cmp-imp-${randomUUID().slice(0, 8)}`;

  // Format 1: Go2 Quadruped eval_team.py JSON -> { red, blue, results: { cond: { all: { episodes, win, draw, loss, falls, floor_share } } } }
  if (payload && typeof payload === "object" && payload.red && payload.blue && payload.results && typeof payload.results === "object") {
    const track: TrackId = "quadruped";
    const redName = opts?.policyAName || cleanCheckpointName(String(payload.red));
    const blueName = opts?.policyBName || cleanCheckpointName(String(payload.blue));
    const redId = ensurePolicy({
      id: `quad-${slugify(redName)}`,
      track,
      name: redName,
      controlArm: opts?.controlArm || payload.control || "position",
      policyFormat: "quad-pt",
    });
    const blueId = ensurePolicy({
      id: `quad-${slugify(blueName)}`,
      track,
      name: blueName,
      controlArm: opts?.controlArm || payload.control || "position",
      policyFormat: "quad-pt",
    });

    let totalW = 0;
    let totalD = 0;
    let totalL = 0;
    let totalEp = 0;
    const condBreakdown: Record<string, any> = {};

    const insertMatch = db.prepare(`
      INSERT INTO matches (
        id, comparison_id, track, policy_a_id, policy_b_id, seed, condition,
        goals_a, goals_b, score_a, weight, ticks, replay_url, created_at
      ) VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, NULL, NULL, ?)
    `);

    db.exec("BEGIN");
    try {
      for (const [cond, byLabel] of Object.entries<any>(payload.results)) {
        if (cond.startsWith("solo")) continue;
        const all = byLabel?.all;
        if (!all || !all.episodes) continue;
        const ep = Number(all.episodes);
        const w = Math.round(Number(all.win || 0) * ep);
        const l = Math.round(Number(all.loss || 0) * ep);
        const d = Math.max(0, ep - w - l);
        const scoreA = (w + 0.5 * d) / Math.max(1, ep);
        totalW += w;
        totalD += d;
        totalL += l;
        totalEp += ep;
        condBreakdown[cond] = { episodes: ep, winsA: w, draws: d, winsB: l, scoreA: +scoreA.toFixed(4), falls: all.falls, floor_share: all.floor_share };
        insertMatch.run(`${comparisonId}-${cond}`, comparisonId, track, redId, blueId, cond, w, l, scoreA, ep, now);
      }

      const overallScore = totalEp > 0 ? +((totalW + 0.5 * totalD) / totalEp).toFixed(4) : 0.5;
      db.prepare(`
        INSERT INTO comparisons (
          id, track, policy_a_id, policy_b_id, runner, status, episodes, seed, swap_sides,
          wins_a, draws, wins_b, goals_a, goals_b, score_a, details_json, rated, created_at, started_at, completed_at
        ) VALUES (?, ?, ?, ?, 'imported', 'completed', ?, 0, 0, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)
      `).run(
        comparisonId,
        track,
        redId,
        blueId,
        totalEp,
        totalW,
        totalD,
        totalL,
        totalW,
        totalL,
        overallScore,
        JSON.stringify({ source: "eval_team.py", red: payload.red, blue: payload.blue, conditions: condBreakdown }),
        now,
        now,
        now,
      );
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }

    return {
      comparisonId,
      track,
      policyA: redId,
      policyB: blueId,
      episodes: totalEp,
      summary: `Imported Go2 eval_team.py: ${redName} vs ${blueName} (${totalW}W-${totalD}D-${totalL}L across ${totalEp} episodes)`,
    };
  }

  // Format 2: PufferFootball GRF attack_vs_defence.py JSON -> { summary: { scene, defence, checkpoint, episodes, scored, conceded, ... }, episodes: [...] }
  if (payload && typeof payload === "object" && payload.summary && payload.summary.checkpoint && payload.summary.defence) {
    const track: TrackId = "puffer-grf";
    const s = payload.summary;
    const atkName = opts?.policyAName || cleanCheckpointName(String(s.checkpoint));
    const defRaw = String(s.defence);
    const botMap: Record<string, string> = {
      "bot:easy": "grf-bot-easy",
      "bot:medium": "grf-bot-medium",
      "bot:hard": "grf-bot-hard",
      random: "grf-random",
      idle: "grf-idle",
    };

    const atkId = ensurePolicy({
      id: `grf-${slugify(atkName)}`,
      track,
      name: atkName,
      controlArm: "entity/simple115",
      policyFormat: "grf-pt",
    });

    const defId =
      botMap[defRaw] ||
      ensurePolicy({
        id: `grf-${slugify(opts?.policyBName || cleanCheckpointName(defRaw))}`,
        track,
        name: opts?.policyBName || cleanCheckpointName(defRaw),
        controlArm: "entity/simple115",
        policyFormat: "grf-pt",
      });

    const ep = Number(s.episodes || payload.episodes?.length || 1);
    const scored = Math.round(Number(s.scored || 0) * ep);
    const conceded = Math.round(Number(s.conceded || 0) * ep);
    const draws = Math.max(0, ep - scored - conceded);
    const scoreA = +((scored + 0.5 * draws) / Math.max(1, ep)).toFixed(4);
    const cond = String(s.scene || "adr:full");
    const seed = opts?.showcaseSeed ?? null;

    db.exec("BEGIN");
    try {
      db.prepare(`
        INSERT INTO matches (
          id, comparison_id, track, policy_a_id, policy_b_id, seed, condition,
          goals_a, goals_b, score_a, weight, ticks, replay_url, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?)
      `).run(`${comparisonId}-0`, comparisonId, track, atkId, defId, seed, cond, scored, conceded, scoreA, ep, now);
      saveGrfReplay(`${comparisonId}-0`, payload.replay);

      db.prepare(`
        INSERT INTO comparisons (
          id, track, policy_a_id, policy_b_id, runner, status, episodes, seed, swap_sides,
          wins_a, draws, wins_b, goals_a, goals_b, score_a, details_json, rated, created_at, started_at, completed_at
        ) VALUES (?, ?, ?, ?, 'imported', 'completed', ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        comparisonId,
        track,
        atkId,
        defId,
        ep,
        seed ?? 0,
        scored,
        draws,
        conceded,
        scored,
        conceded,
        scoreA,
        JSON.stringify({ source: "attack_vs_defence.py", summary: s }),
        opts?.showcaseSeed != null ? 0 : 1,
        now,
        now,
        now,
      );
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }

    return {
      comparisonId,
      track,
      policyA: atkId,
      policyB: defId,
      episodes: ep,
      summary: `Imported GRF attack_vs_defence.py (${cond}): ${atkName} vs ${defRaw} (${scored}W-${draws}D-${conceded}L / ${ep} eps)`,
    };
  }

  // Format 3: Go2 cross-play / heldout JSON (xplay_*.json) -> { blue, control, checkpoints: { redPath: { modes: { sampled|deterministic: { cond: { all: { episodes, wins, draws, losses, score } } } } } } }
  if (payload && typeof payload === "object" && payload.blue && payload.checkpoints && typeof payload.checkpoints === "object") {
    const track: TrackId = "quadruped";
    const control = opts?.controlArm || payload.control || "velocity";
    const blueName = opts?.policyBName || cleanCheckpointName(String(payload.blue));
    const blueId = ensurePolicy({
      id: `quad-${slugify(blueName)}`,
      track,
      name: blueName,
      controlArm: control,
      policyFormat: "quad-pt",
    });

    const insertMatch = db.prepare(`
      INSERT INTO matches (
        id, comparison_id, track, policy_a_id, policy_b_id, seed, condition,
        goals_a, goals_b, score_a, weight, ticks, replay_url, created_at
      ) VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, NULL, '/quadruped/#replays', ?)
    `);

    let firstRedId = "";
    let grandEp = 0;
    let importedPairs = 0;
    const summaries: string[] = [];

    db.exec("BEGIN");
    try {
      for (const [redPath, entry] of Object.entries<any>(payload.checkpoints)) {
        const redName = opts?.policyAName || cleanCheckpointName(String(redPath));
        const redId = ensurePolicy({
          id: `quad-${slugify(redName)}`,
          track,
          name: redName,
          controlArm: control,
          policyFormat: "quad-pt",
        });
        if (redId === blueId) continue;
        if (!firstRedId) firstRedId = redId;

        const modeMap = entry?.modes?.sampled || entry?.modes?.deterministic || Object.values<any>(entry?.modes || {})[0];
        if (!modeMap || typeof modeMap !== "object") continue;

        const pairCompId = importedPairs === 0 ? comparisonId : `cmp-imp-${randomUUID().slice(0, 8)}`;
        let totalW = 0;
        let totalD = 0;
        let totalL = 0;
        let totalEp = 0;
        const condBreakdown: Record<string, any> = {};

        for (const [cond, byLabel] of Object.entries<any>(modeMap)) {
          if (cond.startsWith("solo")) continue;
          const all = byLabel?.all;
          if (!all || !all.episodes) continue;
          const ep = Number(all.episodes);
          const w = all.wins != null ? Number(all.wins) : Math.round(Number(all.win || 0) * ep);
          const l = all.losses != null ? Number(all.losses) : Math.round(Number(all.loss || 0) * ep);
          const d = all.draws != null ? Number(all.draws) : Math.max(0, ep - w - l);
          const scoreA = all.score != null ? Number(all.score) : (w + 0.5 * d) / Math.max(1, ep);
          totalW += w;
          totalD += d;
          totalL += l;
          totalEp += ep;
          condBreakdown[cond] = {
            episodes: ep,
            winsA: w,
            draws: d,
            winsB: l,
            scoreA: +scoreA.toFixed(4),
            falls: all.falls_per_red_robot,
            floor_share: all.red_floor_share,
          };
          insertMatch.run(`${pairCompId}-${cond}`, pairCompId, track, redId, blueId, cond, w, l, +scoreA.toFixed(4), ep, now);
        }

        if (totalEp > 0) {
          const overallScore = +((totalW + 0.5 * totalD) / totalEp).toFixed(4);
          db.prepare(`
            INSERT INTO comparisons (
              id, track, policy_a_id, policy_b_id, runner, status, episodes, seed, swap_sides,
              wins_a, draws, wins_b, goals_a, goals_b, score_a, details_json, rated, created_at, started_at, completed_at
            ) VALUES (?, ?, ?, ?, 'imported', 'completed', ?, 0, 0, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)
          `).run(
            pairCompId,
            track,
            redId,
            blueId,
            totalEp,
            totalW,
            totalD,
            totalL,
            totalW,
            totalL,
            overallScore,
            JSON.stringify({ source: "xplay-isaac", red: redPath, blue: payload.blue, control, conditions: condBreakdown }),
            now,
            now,
            now,
          );
          grandEp += totalEp;
          importedPairs++;
          summaries.push(`${redName} vs ${blueName} (${totalW}W-${totalD}D-${totalL}L)`);
        }
      }
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }

    if (importedPairs === 0) {
      throw new Error("xplay JSON contained no non-self head-to-head conditions.");
    }
    return {
      comparisonId,
      track,
      policyA: firstRedId,
      policyB: blueId,
      episodes: grandEp,
      summary: `Imported Isaac Sim Go2 cross-play (${grandEp} eps): ${summaries.join("; ")}`,
    };
  }

  throw new Error(
    "Unrecognized JSON format. Supported formats: Go2 eval_team.py / xplay JSON or GRF attack_vs_defence.py JSON.",
  );
}
