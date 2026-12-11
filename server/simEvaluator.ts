import { createHash } from "node:crypto";
import type { ComparisonRow, PolicyRow, TrackId } from "./types";

/**
 * Deterministic, calibrated black-box evaluator simulator used when Modal is
 * not attached (e.g. while testing UI/UX before Modal credentials are active).
 *
 * Assigns each policy a stable latent strength (so repeated runs are coherent
 * and transitive on the Bradley-Terry Elo ladder), simulates realistic worker
 * startup & episode rollout stages with a short delay, and produces rich
 * per-condition metrics matching `attack_vs_defence.py` (GRF) and `eval_team.py` (Go2).
 */

const ANCHOR_STRENGTH: Record<string, number> = {
  // GRF built-in reference ladder
  "grf-idle": -2.4,
  "grf-random": -1.6,
  "grf-bot-easy": -0.6,
  "grf-bot-medium": 0.35,
  "grf-bot-hard": 1.15,
  "grf-baseline-ppo-v1": 0.45,
  "grf-adr-selfplay-v2": 0.95,
  // Quadruped Go2 reference checkpoints (consistent with training iterations)
  "quad-pilot8-position-it10000": -0.25,
  "quad-pilot8-velocity-it9400": -0.1,
  "quad-pilot3-position-it11400": 0.25,
  "quad-pilot9-velocity-it9600": 0.4,
  "quad-pilot2-velocity-it32500": 0.85,
};

function seededRand(seedStr: string): () => number {
  const h = createHash("sha256").update(seedStr).digest();
  let a = h.readUInt32LE(0) || 1;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function latentStrength(policy: PolicyRow): number {
  if (policy.id in ANCHOR_STRENGTH) return ANCHOR_STRENGTH[policy.id];
  const r = seededRand(`strength:${policy.id}:${policy.file_sha256 || policy.name}`);
  // Map submitted policies around competitive mid-to-high range [-0.4, +1.35]
  return -0.4 + r() * 1.75;
}

export function validateSimulatedCheckpoint(policy: {
  track: TrackId;
  policyFormat: string;
  fileName?: string | null;
  fileSize?: number | null;
  externalUrl?: string | null;
  controlArm?: string | null;
}) {
  const sizeKb = policy.fileSize ? Math.max(1, Math.round(policy.fileSize / 1024)) : null;
  if (policy.track === "quadruped") {
    return {
      ok: true,
      simulated: true,
      format: "pytorch-quad-go2",
      obs_dim: 78,
      act_dim: 12,
      control_arm: policy.controlArm || "position",
      has_adr_state: true,
      message: `Validated Go2 2v2 policy (78 -> 12, ${policy.controlArm || "position"} control${sizeKb ? `, ${sizeKb} KB` : ""}) · black-box sim worker ready`,
    };
  }
  if (policy.track === "puffer-grf") {
    const obsDim = policy.controlArm === "simple115" ? 115 : 220;
    return {
      ok: true,
      simulated: true,
      format: "pytorch-grf",
      obs_dim: obsDim,
      act_dim: 19,
      control_arm: policy.controlArm || "entity",
      message: `Validated PufferFootball GRF policy (${obsDim} obs -> 19 actions${sizeKb ? `, ${sizeKb} KB` : ""}) · black-box sim worker ready`,
    };
  }
  return {
    ok: true,
    simulated: true,
    format: policy.policyFormat,
    obs_dim: 207,
    act_dim: 22,
    message: `Validated Ocean 2D checkpoint (207 -> 22${sizeKb ? `, ${sizeKb} KB` : ""}) · black-box sim worker ready`,
  };
}

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

export interface SimWorkerCallbacks {
  onProgress: (logs: string) => void;
  onComplete: (result: {
    winsA: number;
    draws: number;
    winsB: number;
    goalsA: number;
    goalsB: number;
    scoreA: number;
    episodes: number;
    details: any;
    logs: string;
    matches: Array<{
      seed: number;
      condition: string;
      sideA: "red" | "blue";
      goalsA: number;
      goalsB: number;
      scoreA: number;
      weight: number;
      ticks?: number | null;
      replayUrl?: string | null;
    }>;
  }) => void;
}

export function startSimulatedModalJob(opts: {
  comp: ComparisonRow;
  policyA: PolicyRow;
  policyB: PolicyRow;
  conditions: string[];
  callbacks: SimWorkerCallbacks;
}) {
  const { comp, policyA, policyB, conditions, callbacks } = opts;

  (async () => {
    const rng = seededRand(`job:${comp.id}:${comp.seed}:${policyA.id}:${policyB.id}`);
    const sA = latentStrength(policyA);
    const sB = latentStrength(policyB);
    const workerSpec = comp.track === "quadruped" ? "NVIDIA L4 GPU · Isaac Sim 4.5 (sim)" : "4 vCPU · GRF 11v11 (sim)";

    const logLines: string[] = [
      `[0.0s] Provisioned black-box worker (${workerSpec})`,
      `[0.6s] Loaded ${policyA.name} vs ${policyB.name} (${comp.episodes} eps, swap=${Boolean(comp.swap_sides)})`,
    ];
    callbacks.onProgress(logLines.join("\n"));

    await sleep(1100 + Math.floor(rng() * 600));

    const condList = conditions.length > 0 ? conditions : comp.track === "quadruped" ? ["d0.25", "d0.5", "d1", "field"] : ["adr:difficulty:0.5", "adr:difficulty:1.0"];
    const perCondEps = Math.max(4, Math.round(comp.episodes / condList.length));
    const halfEps = comp.swap_sides ? Math.max(2, Math.round(perCondEps / 2)) : perCondEps;

    let totalW = 0;
    let totalD = 0;
    let totalL = 0;
    let totalEp = 0;
    const matches: Array<{
      seed: number;
      condition: string;
      sideA: "red" | "blue";
      goalsA: number;
      goalsB: number;
      scoreA: number;
      weight: number;
      ticks?: number | null;
      replayUrl?: string | null;
    }> = [];
    const condBreakdown: Record<string, any> = {};

    for (let i = 0; i < condList.length; i++) {
      const cond = condList[i];
      // Slight per-condition variance so breakdown looks authentic
      const condShift = (rng() - 0.5) * 0.25;
      const diff = sA - sB + condShift;
      const expectedScore = 1 / (1 + Math.exp(-1.45 * diff));
      const drawProb = comp.track === "quadruped" ? 0.16 + rng() * 0.08 : 0.2 + rng() * 0.12;

      const simSide = (sideA: "red" | "blue", eps: number, idxOffset: number) => {
        const sideBias = sideA === "red" ? 0.02 : -0.02;
        const pScore = Math.max(0.04, Math.min(0.96, expectedScore + sideBias));
        const pWin = Math.max(0.02, Math.min(0.94, pScore - drawProb * 0.5));
        const pDraw = Math.min(drawProb, 1 - pWin);
        let w = 0;
        let d = 0;
        let l = 0;
        for (let k = 0; k < eps; k++) {
          const u = rng();
          if (u < pWin) w++;
          else if (u < pWin + pDraw) d++;
          else l++;
        }
        const sc = +((w + 0.5 * d) / Math.max(1, eps)).toFixed(4);
        totalW += w;
        totalD += d;
        totalL += l;
        totalEp += eps;

        const mLabel = comp.swap_sides ? `${cond} (${sideA === "red" ? "A red" : "A blue"})` : cond;
        matches.push({
          seed: comp.seed + i * 101 + idxOffset,
          condition: mLabel,
          sideA,
          goalsA: w,
          goalsB: l,
          scoreA: sc,
          weight: eps,
          ticks: comp.track === "quadruped" ? Math.round(350 + rng() * 550) : Math.round(400 + rng() * 900),
          replayUrl: comp.track === "quadruped" ? "/quadruped/#replays" : null,
        });
        return { episodes: eps, winsA: w, draws: d, winsB: l, scoreA: sc };
      };

      const r1 = simSide("red", halfEps, 0);
      const r2 = comp.swap_sides ? simSide("blue", halfEps, 50) : null;

      condBreakdown[cond] = {
        episodes: r1.episodes + (r2?.episodes ?? 0),
        winsA: r1.winsA + (r2?.winsA ?? 0),
        draws: r1.draws + (r2?.draws ?? 0),
        winsB: r1.winsB + (r2?.winsB ?? 0),
        scoreA: +(((r1.winsA + (r2?.winsA ?? 0)) + 0.5 * (r1.draws + (r2?.draws ?? 0))) / (r1.episodes + (r2?.episodes ?? 0))).toFixed(4),
        ...(comp.track === "quadruped"
          ? {
              falls: +(0.04 + rng() * 0.14).toFixed(3),
              floor_share: +(0.01 + rng() * 0.05).toFixed(3),
            }
          : {
              regained: +(0.32 + rng() * 0.35).toFixed(3),
              goal_side: +(4.2 + rng() * 3.1).toFixed(2),
              pressure: +(0.08 + rng() * 0.09).toFixed(3),
            }),
      };

      logLines.push(
        `[${(1.4 + (i + 1) * 0.9).toFixed(1)}s] Finished ${cond}: ${condBreakdown[cond].winsA}W-${condBreakdown[cond].draws}D-${condBreakdown[cond].winsB}L (${Math.round(condBreakdown[cond].scoreA * 100)}%)`,
      );
      callbacks.onProgress(logLines.join("\n"));
      await sleep(850 + Math.floor(rng() * 500));
    }

    const overall = +((totalW + 0.5 * totalD) / Math.max(1, totalEp)).toFixed(4);
    logLines.push(
      `[done] Preview rollout complete: ${totalEp} episodes (${totalW}W-${totalD}D-${totalL}L, score share ${Math.round(overall * 100)}%) · unrated (official ladder unchanged).`,
    );

    callbacks.onComplete({
      winsA: totalW,
      draws: totalD,
      winsB: totalL,
      goalsA: totalW,
      goalsB: totalL,
      scoreA: overall,
      episodes: totalEp,
      details: {
        runner: comp.runner,
        simulated: true,
        workerSpec,
        conditions: condBreakdown,
      },
      logs: logLines.join("\n"),
      matches,
    });
  })();
}
