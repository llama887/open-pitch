import { readFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";
import { BOT_BY_ID, makeView, type Controller } from "../src/sim/bots";
import { hashSeed } from "../src/sim/dmath";
import { PLAYERS_PER_SIDE, SoccerEnv } from "../src/sim/env";
const UPLOADS_DIR = process.env.DATA_DIR ? join(process.env.DATA_DIR, "uploads") : "data/uploads";
import type { PolicyRow } from "./types";

type StepFn = (env: SoccerEnv, slot: 0 | 1, outAct: Int8Array) => void;

function compileJsPolicy(code: string): (obs: Float32Array, rawOut: Int8Array) => void {
  // Accept either `function act(obs, out) { ... }` or `export default function act(obs, out) { ... }`
  const cleaned = code
    .replace(/^\s*export\s+default\s+/gm, "const __default_export = ")
    .replace(/^\s*export\s+(?=function|const|let|var)/gm, "");

  const wrapped = `
    "use strict";
    ${cleaned}
    const __fn = (typeof __default_export === "function" ? __default_export : (typeof act === "function" ? act : (typeof policy === "function" ? policy : null)));
    if (typeof __fn !== "function") {
      throw new Error("Policy JS file must define a function named act(obs, out) or export default function(obs, out)");
    }
    __fn;
  `;

  const sandbox = { Math, Float32Array, Int8Array, Int32Array, Array, Number, isNaN, isFinite };
  const ctx = vm.createContext(sandbox);
  const script = new vm.Script(wrapped);
  const fn = script.runInContext(ctx, { timeout: 250 }) as (obs: Float32Array, out: Int8Array) => unknown;

  return (obs: Float32Array, rawOut: Int8Array) => {
    rawOut.fill(0);
    const ret = fn(obs, rawOut);
    if (Array.isArray(ret) || ArrayBuffer.isView(ret)) {
      const arr = ret as ArrayLike<number>;
      for (let i = 0; i < Math.min(rawOut.length, arr.length); i++) {
        const v = arr[i] | 0;
        // Support both {-1, 0, 1} and {0, 1, 2} conventions seamlessly
        rawOut[i] = v === 2 ? 1 : Math.max(-1, Math.min(1, v));
      }
    }
  };
}

export function validateOceanJsPolicy(filePath: string): {
  ok: boolean;
  obs_dim: number;
  act_dim: number;
  avg_us: number;
  message: string;
} {
  const code = readFileSync(filePath, "utf8");
  const fn = compileJsPolicy(code);
  const env = new SoccerEnv({ playersPerSide: PLAYERS_PER_SIDE, seed: 1337 });
  const obs = new Float32Array(207);
  const out = new Int8Array(22);
  const t0 = performance.now();
  const iters = 20;
  for (let i = 0; i < iters; i++) {
    env.observe(0, obs);
    fn(obs, out);
  }
  const avgUs = Math.round(((performance.now() - t0) * 1000) / iters);
  return {
    ok: true,
    obs_dim: 207,
    act_dim: 22,
    avg_us: avgUs,
    message: `Validated Ocean 2D JS policy (${avgUs} µs/tick on 207-float obs -> 22 actions)`,
  };
}

function makeStepFn(policy: PolicyRow, seed: number, slotLabel: string): StepFn {
  if (policy.policy_format === "ocean-house" && BOT_BY_ID[policy.id]) {
    const ctrl: Controller = BOT_BY_ID[policy.id].create(hashSeed(seed, slotLabel, policy.id));
    const raw = new Int8Array(2 * PLAYERS_PER_SIDE);
    return (env, slot, outAct) => {
      raw.fill(0);
      ctrl(makeView(env, slot), raw);
      for (let k = 0; k < raw.length; k++) outAct[k] = raw[k] + 1;
    };
  }
  if (policy.policy_format === "ocean-js" && policy.file_path) {
    const code = readFileSync(join(UPLOADS_DIR, policy.file_path), "utf8");
    const fn = compileJsPolicy(code);
    const obs = new Float32Array(207);
    const raw = new Int8Array(2 * PLAYERS_PER_SIDE);
    return (env, slot, outAct) => {
      env.observe(slot, obs);
      fn(obs, raw);
      for (let k = 0; k < raw.length; k++) outAct[k] = Math.max(0, Math.min(2, raw[k] + 1));
    };
  }
  throw new Error(`Policy ${policy.id} (${policy.policy_format}) requires Modal evaluator rather than local Ocean runner`);
}

export function canRunLocallyOcean(policyA: PolicyRow, policyB: PolicyRow): boolean {
  const localFormats = new Set(["ocean-house", "ocean-js"]);
  return (
    policyA.track === "puffer-ocean" &&
    policyB.track === "puffer-ocean" &&
    localFormats.has(policyA.policy_format) &&
    localFormats.has(policyB.policy_format)
  );
}

export interface OceanSeriesMatch {
  seed: number;
  sideA: "red" | "blue";
  goalsA: number;
  goalsB: number;
  scoreA: number;
  ticks: number;
  replayUrl: string | null;
}

export function runLocalOceanComparison(opts: {
  policyA: PolicyRow;
  policyB: PolicyRow;
  episodes: number;
  seed: number;
  swapSides: boolean;
}) {
  const { policyA, policyB, seed, swapSides } = opts;
  const numSeeds = Math.max(1, Math.min(100, swapSides ? Math.ceil(opts.episodes / 2) : opts.episodes));
  const matches: OceanSeriesMatch[] = [];

  let winsA = 0;
  let draws = 0;
  let winsB = 0;
  let goalsA = 0;
  let goalsB = 0;

  const bothHouse = policyA.policy_format === "ocean-house" && policyB.policy_format === "ocean-house";

  const playOne = (red: PolicyRow, blue: PolicyRow, matchSeed: number, aIsRed: boolean) => {
    const env = new SoccerEnv({ playersPerSide: PLAYERS_PER_SIDE, seed: matchSeed });
    const stepRed = makeStepFn(red, matchSeed, "slot0");
    const stepBlue = makeStepFn(blue, matchSeed, "slot1");
    const act: [Int8Array, Int8Array] = [new Int8Array(22), new Int8Array(22)];
    while (!env.done) {
      stepRed(env, 0, act[0]);
      stepBlue(env, 1, act[1]);
      env.step(act);
    }
    const ga = aIsRed ? env.scores[0] : env.scores[1];
    const gb = aIsRed ? env.scores[1] : env.scores[0];
    const scoreA = ga > gb ? 1 : ga < gb ? 0 : 0.5;
    if (scoreA === 1) winsA++;
    else if (scoreA === 0) winsB++;
    else draws++;
    goalsA += ga;
    goalsB += gb;

    const replayUrl = bothHouse
      ? `/arena/?a=${encodeURIComponent(red.id)}&b=${encodeURIComponent(blue.id)}&seed=${matchSeed}`
      : null;

    matches.push({
      seed: matchSeed,
      sideA: aIsRed ? "red" : "blue",
      goalsA: ga,
      goalsB: gb,
      scoreA,
      ticks: env.tick,
      replayUrl,
    });
  };

  for (let i = 0; i < numSeeds; i++) {
    const mSeed = hashSeed(seed, "cmp", i);
    playOne(policyA, policyB, mSeed, true);
    if (swapSides) {
      playOne(policyB, policyA, mSeed, false);
    }
  }

  const total = matches.length;
  const scoreA = total > 0 ? +((winsA + draws * 0.5) / total).toFixed(4) : 0.5;
  return {
    winsA,
    draws,
    winsB,
    goalsA,
    goalsB,
    scoreA,
    episodes: total,
    matches,
  };
}
