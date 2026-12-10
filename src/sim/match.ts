import { BOT_BY_ID, makeView, type Controller } from "./bots";
import { hashSeed } from "./dmath";
import { ppsForMode, SoccerEnv, type MatchEvent, type Mode, type Track } from "./env";

export interface MatchSpec {
  track: Track;
  mode: Mode;
  /** Bot id in the left slot (slot 0, red, attacks +x). */
  a: string;
  /** Bot id in the right slot (slot 1, cyan). */
  b: string;
  seed: number;
}

export interface MatchResult {
  score: [number, number];
  winner: 0 | 1 | -1;
  steps: number;
  events: MatchEvent[];
}

/** Steps an env with two bot controllers. The browser drives it frame by frame; the league script runs it to completion. */
export class MatchRunner {
  readonly env: SoccerEnv;
  readonly spec: MatchSpec;
  private ctrl: [Controller, Controller];
  private raw: [Int8Array, Int8Array];
  private act: [Int8Array, Int8Array];
  /** Optional manual override for slot 0 player 0: [steer, throttle] in {-1,0,1}. */
  human: [number, number] | null = null;

  constructor(spec: MatchSpec) {
    this.spec = spec;
    const pps = ppsForMode(spec.mode);
    this.env = new SoccerEnv({ playersPerSide: pps, seed: spec.seed });
    const A = BOT_BY_ID[spec.a];
    const B = BOT_BY_ID[spec.b];
    if (!A || !B) throw new Error(`unknown bot ${spec.a} or ${spec.b}`);
    this.ctrl = [A.create(hashSeed(spec.seed, "slot0", spec.a)), B.create(hashSeed(spec.seed, "slot1", spec.b))];
    this.raw = [new Int8Array(2 * pps), new Int8Array(2 * pps)];
    this.act = [new Int8Array(2 * pps), new Int8Array(2 * pps)];
  }

  step() {
    const env = this.env;
    if (env.done) return;
    for (let s = 0; s < 2; s++) {
      const raw = this.raw[s];
      raw.fill(0);
      this.ctrl[s](makeView(env, s as 0 | 1), raw);
      for (let k = 0; k < raw.length; k++) this.act[s][k] = raw[k] + 1;
    }
    if (this.human) {
      this.act[0][0] = this.human[0] + 1;
      this.act[0][1] = this.human[1] + 1;
    }
    env.step(this.act);
  }

  result(): MatchResult {
    const e = this.env;
    return { score: [e.scores[0], e.scores[1]], winner: e.winner, steps: e.tick, events: e.events.slice() };
  }
}

export function runMatch(spec: MatchSpec): MatchResult {
  const r = new MatchRunner(spec);
  while (!r.env.done) r.step();
  return r.result();
}
