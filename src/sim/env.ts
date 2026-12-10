// TypeScript port of PufferLib Ocean `soccer` (ocean/soccer/soccer.h, branch 5.0).
// Physics, spawn logic, observation layout, scoring and timeout are kept as in
// the C source. The ladder plays full 11v11: soccer.h compiled with
// PLAYERS_PER_SIDE 11 (upstream ships 5). Defaults come from config/soccer.ini.
//
// This engine is the PufferFootball track only. The quadruped track comes from
// the Isaac Sim / Isaac Lab Go2 project (see scripts/isaac/import.ts).

import { clamp, dcos, dsin, makeRng, PI, wrapAngle } from "./dmath";

export type Track = "pufferfootball" | "quadruped";
/** PufferFootball is played 11v11 only. */
export type Mode = "11v11";

export const PLAYER_RADIUS = 18;
export const BALL_RADIUS = 8;
export const PLAYER_MASS = 2.4;
export const BALL_MASS = 0.35;
export const MAX_SPEED = 70;
export const MIN_SPEED = -50;
export const MAX_BALL_SPEED = 2 * MAX_SPEED;
export const GOAL_LIMIT = 2;
export const MAX_BALL_BOUNCES = 100;

/** Values from PufferLib config/soccer.ini [env]. */
export const DEFAULT_PARAMS = {
  maxSteps: 3000,
  accel: 120,
  turnRate: 2.6,
  playerFriction: 0.65,
  ballFriction: 0.05,
  restitution: 0.92,
  dt: 0.05,
};

export interface Player {
  x: number;
  y: number;
  vx: number;
  vy: number;
  speed: number;
  heading: number;
}

export interface Ball {
  x: number;
  y: number;
  vx: number;
  vy: number;
}

export type MatchEvent = { t: number; type: "goal"; slot: 0 | 1 };

export interface EnvOptions {
  playersPerSide: number;
  seed: number;
  maxSteps?: number;
}

export class SoccerEnv {
  readonly pps: number;
  readonly numPlayers: number;
  readonly scale: number;
  readonly W: number;
  readonly H: number;
  readonly goalDepth: number;
  readonly goalYMin: number;
  readonly goalYMax: number;
  readonly diag: number;
  readonly maxSteps: number;
  readonly p = DEFAULT_PARAMS;

  players: Player[] = [];
  ball: Ball = { x: 0, y: 0, vx: 0, vy: 0 };
  prevPlayers: { x: number; y: number; heading: number }[] = [];
  prevBall = { x: 0, y: 0 };
  scores: [number, number] = [0, 0];
  ballBounces: [number, number] = [0, 0];
  tick = 0;
  done = false;
  winner: 0 | 1 | -1 = -1;
  events: MatchEvent[] = [];
  /** Shaped reward per slot this step, as in the C env (goal + ball progress + outcome). */
  rewards: [number, number] = [0, 0];
  returns: [number, number] = [0, 0];
  private rng: () => number;

  constructor(opts: EnvOptions) {
    this.pps = opts.playersPerSide;
    this.numPlayers = 2 * this.pps;
    this.scale = 1.125 * Math.sqrt(this.pps);
    this.W = 240 * this.scale;
    this.H = 135 * this.scale;
    this.goalDepth = 10 * this.scale;
    this.goalYMin = 45 * this.scale;
    this.goalYMax = 90 * this.scale;
    this.diag = Math.sqrt(this.W * this.W + this.H * this.H);
    this.maxSteps = opts.maxSteps ?? DEFAULT_PARAMS.maxSteps;
    this.rng = makeRng(opts.seed);
    for (let i = 0; i < this.numPlayers; i++) {
      this.players.push({ x: 0, y: 0, vx: 0, vy: 0, speed: 0, heading: 0 });
      this.prevPlayers.push({ x: 0, y: 0, heading: 0 });
    }
    this.reset();
  }

  private randf(lo: number, hi: number) {
    return lo + this.rng() * (hi - lo);
  }

  reset() {
    this.tick = 0;
    this.scores = [0, 0];
    this.ballBounces = [0, 0];
    this.done = false;
    this.winner = -1;
    this.events = [];
    this.returns = [0, 0];
    this.resetRally();
    this.snapshot();
  }

  private setVel(pl: Player) {
    pl.vx = pl.speed * dcos(pl.heading);
    pl.vy = pl.speed * dsin(pl.heading);
  }

  /** reset_rally_state: random mirrored spawns in each half, ball at centre. */
  resetRally() {
    const halfW = this.W * 0.5;
    const xMin = PLAYER_RADIUS * 2;
    const xMax = halfW - PLAYER_RADIUS * 2;
    const yMin = PLAYER_RADIUS + 8;
    const yMax = this.H - PLAYER_RADIUS - 8;
    const fbx = [0.18, 0.48, 0.48, 0.78, 0.78];
    const fby = [0.5, 0.22, 0.78, 0.32, 0.68];
    const minSep2 = (2.15 * PLAYER_RADIUS) ** 2;
    for (let i = 0; i < this.pps; i++) {
      let bx = xMin;
      let by = yMin;
      let placed = false;
      for (let attempt = 0; attempt < 64 && !placed; attempt++) {
        bx = this.randf(xMin, xMax);
        by = this.randf(yMin, yMax);
        placed = true;
        for (let o = 0; o < i; o++) {
          const dx = bx - this.players[o].x;
          const dy = by - this.players[o].y;
          if (dx * dx + dy * dy < minSep2) {
            placed = false;
            break;
          }
        }
      }
      if (!placed) {
        // soccer.h sizes these tables PLAYERS_PER_SIDE but lists five values; C zero-fills the rest.
        bx = xMin + (fbx[i] ?? 0) * (xMax - xMin);
        by = yMin + (fby[i] ?? 0) * (yMax - yMin);
      }
      const h = this.randf(-PI, PI);
      const v = this.randf(0, MAX_SPEED * 0.2);
      const a = this.players[i];
      const b = this.players[this.pps + i];
      a.x = bx; a.y = by; a.speed = v; a.heading = h;
      b.x = this.W - bx; b.y = by; b.speed = v; b.heading = wrapAngle(h + PI);
      this.setVel(a);
      this.setVel(b);
    }
    this.ball.x = this.W * 0.5;
    this.ball.y = this.H * 0.5;
    this.ball.vx = 0;
    this.ball.vy = 0;
  }

  snapshot() {
    for (let i = 0; i < this.numPlayers; i++) {
      const pl = this.players[i];
      const pp = this.prevPlayers[i];
      pp.x = pl.x;
      pp.y = pl.y;
      pp.heading = pl.heading;
    }
    this.prevBall.x = this.ball.x;
    this.prevBall.y = this.ball.y;
  }

  /** Elastic circle collision from soccer.h. Returns true if an impulse was applied. */
  private collide(a: Player | Ball, am: number, ar: number, b: Player | Ball, bm: number, br: number): boolean {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const d2 = dx * dx + dy * dy;
    const minD = ar + br;
    if (d2 >= minD * minD) return false;
    let d = Math.sqrt(d2);
    if (d < 1e-5) d = 1e-5;
    const nx = dx / d;
    const ny = dy / d;
    const overlap = minD - d;
    const ia = 1 / am;
    const ib = 1 / bm;
    const is = ia + ib;
    a.x -= overlap * (ia / is) * nx;
    a.y -= overlap * (ia / is) * ny;
    b.x += overlap * (ib / is) * nx;
    b.y += overlap * (ib / is) * ny;
    const rvn = (b.vx - a.vx) * nx + (b.vy - a.vy) * ny;
    if (rvn >= 0) return false;
    const imp = (-(1 + this.p.restitution) * rvn) / is;
    a.vx -= imp * nx * ia;
    a.vy -= imp * ny * ia;
    b.vx += imp * nx * ib;
    b.vy += imp * ny * ib;
    return true;
  }

  private reproject(pl: Player) {
    pl.speed = clamp(pl.vx * dcos(pl.heading) + pl.vy * dsin(pl.heading), MIN_SPEED, MAX_SPEED);
    this.setVel(pl);
  }

  /**
   * Advance one tick. `actions[slot]` holds 2*pps ints in {0,1,2} laid out as
   * [steer_0, throttle_0, steer_1, throttle_1, ...] exactly like the C env.
   */
  step(actions: [ArrayLike<number>, ArrayLike<number>]) {
    if (this.done) return;
    this.snapshot();
    this.rewards = [0, 0];
    const prevBallX = this.ball.x;
    this.tick += 1;
    const P = this.p;

    for (let team = 0; team < 2; team++) {
      const act = actions[team];
      for (let i = 0; i < this.pps; i++) {
        const pl = this.players[team * this.pps + i];
        const steer = ((act[2 * i] ?? 1) | 0) - 1;
        const throttle = ((act[2 * i + 1] ?? 1) | 0) - 1;
        const speedScale = Math.abs(pl.speed) / MAX_SPEED;
        const turnScale = 0.25 + 0.75 * speedScale;
        pl.heading = wrapAngle(pl.heading + steer * P.turnRate * turnScale * P.dt);
        pl.speed = clamp(pl.speed + throttle * P.accel * P.dt, MIN_SPEED, MAX_SPEED);
        pl.speed *= 1 - P.playerFriction * P.dt;
        this.setVel(pl);
        pl.x += pl.vx * P.dt;
        pl.y += pl.vy * P.dt;
      }
    }

    const N = this.numPlayers;
    for (let a = 0; a < N; a++) {
      for (let b = a + 1; b < N; b++) {
        const pa = this.players[a];
        const pb = this.players[b];
        if (!this.collide(pa, PLAYER_MASS, PLAYER_RADIUS, pb, PLAYER_MASS, PLAYER_RADIUS)) continue;
        this.reproject(pa);
        this.reproject(pb);
      }
    }

    for (let i = 0; i < N; i++) {
      const pl = this.players[i];
      if (!this.collide(pl, PLAYER_MASS, PLAYER_RADIUS, this.ball, BALL_MASS, BALL_RADIUS)) continue;
      this.reproject(pl);
      const bs = Math.sqrt(this.ball.vx * this.ball.vx + this.ball.vy * this.ball.vy);
      if (bs > MAX_BALL_SPEED) {
        this.ball.vx *= MAX_BALL_SPEED / bs;
        this.ball.vy *= MAX_BALL_SPEED / bs;
      }
      const team = i < this.pps ? 0 : 1;
      if (this.ballBounces[team] < MAX_BALL_BOUNCES) this.ballBounces[team] += 1;
    }

    const ball = this.ball;
    ball.vx *= 1 - P.ballFriction * P.dt;
    ball.vy *= 1 - P.ballFriction * P.dt;
    ball.x += ball.vx * P.dt;
    ball.y += ball.vy * P.dt;

    for (const pl of this.players) {
      pl.x = clamp(pl.x, PLAYER_RADIUS, this.W - PLAYER_RADIUS);
      pl.y = clamp(pl.y, PLAYER_RADIUS, this.H - PLAYER_RADIUS);
    }

    let scorer: -1 | 0 | 1 = -1;
    if (ball.y >= this.goalYMin && ball.y <= this.goalYMax) {
      if (ball.x - BALL_RADIUS <= 0) scorer = 1;
      else if (ball.x + BALL_RADIUS >= this.W) scorer = 0;
    }
    if (scorer !== -1) {
      this.scores[scorer] += 1;
      this.reward(scorer, 0.75);
      this.reward(1 - scorer, -0.75);
      this.events.push({ t: this.tick, type: "goal", slot: scorer });
      if (this.scores[scorer] === GOAL_LIMIT) {
        this.reward(scorer, 1);
        this.reward(1 - scorer, -1);
        this.finish(scorer);
        return;
      }
      this.resetRally();
      this.snapshot();
    } else {
      if (ball.x < BALL_RADIUS) {
        ball.x = BALL_RADIUS;
        if (ball.vx < 0) ball.vx = -ball.vx * P.restitution;
      } else if (ball.x > this.W - BALL_RADIUS) {
        ball.x = this.W - BALL_RADIUS;
        if (ball.vx > 0) ball.vx = -ball.vx * P.restitution;
      }
      if (ball.y < BALL_RADIUS) {
        ball.y = BALL_RADIUS;
        if (ball.vy < 0) ball.vy = -ball.vy * P.restitution;
      } else if (ball.y > this.H - BALL_RADIUS) {
        ball.y = this.H - BALL_RADIUS;
        if (ball.vy > 0) ball.vy = -ball.vy * P.restitution;
      }
      const progress = (0.141525581 * (ball.x - prevBallX)) / this.W;
      this.reward(0, progress);
      this.reward(1, -progress);
    }

    if (this.tick >= this.maxSteps) {
      const w = this.scores[0] > this.scores[1] ? 0 : this.scores[1] > this.scores[0] ? 1 : -1;
      if (w !== -1) {
        this.reward(w, 1);
        this.reward(1 - w, -1);
      }
      this.finish(w as 0 | 1 | -1);
    }
  }

  private reward(slot: number, r: number) {
    this.rewards[slot as 0 | 1] += r;
    this.returns[slot as 0 | 1] += r;
  }

  private finish(w: 0 | 1 | -1) {
    this.done = true;
    this.winner = w;
  }

  /**
   * compute_observations from soccer.h for one slot. Length is
   * 4 + 5 + 6 * (2 * pps) + 6 * pps (207 for 11v11).
   */
  observe(team: 0 | 1, out?: Float32Array): Float32Array {
    const size = 9 + 6 * this.numPlayers + 6 * this.pps;
    const obs = out ?? new Float32Array(size);
    const opp = 1 - team;
    const flip = team === 0 ? 1 : -1;
    const { W, H } = this;
    let k = 0;
    const b = this.ball;
    obs[k++] = flip * ((2 * b.x) / W - 1);
    obs[k++] = flip * ((2 * b.y) / H - 1);
    obs[k++] = (flip * b.vx) / MAX_SPEED;
    obs[k++] = (flip * b.vy) / MAX_SPEED;
    obs[k++] = this.tick / this.maxSteps;
    obs[k++] = this.scores[team] / GOAL_LIMIT;
    obs[k++] = this.scores[opp] / GOAL_LIMIT;
    obs[k++] = this.ballBounces[team] / MAX_BALL_BOUNCES;
    obs[k++] = this.ballBounces[opp] / MAX_BALL_BOUNCES;
    for (let side = 0; side < 2; side++) {
      const owner = side === 0 ? team : opp;
      for (let i = 0; i < this.pps; i++) {
        const pl = this.players[owner * this.pps + i];
        obs[k++] = flip * ((2 * pl.x) / W - 1);
        obs[k++] = flip * ((2 * pl.y) / H - 1);
        obs[k++] = (flip * pl.vx) / MAX_SPEED;
        obs[k++] = (flip * pl.vy) / MAX_SPEED;
        obs[k++] = flip * dcos(pl.heading);
        obs[k++] = flip * dsin(pl.heading);
      }
    }
    const gx = team === 0 ? W : 0;
    const gy = 0.5 * (this.goalYMin + this.goalYMax);
    for (let i = 0; i < this.pps; i++) {
      const pl = this.players[team * this.pps + i];
      const c = dcos(pl.heading);
      const s = dsin(pl.heading);
      let dx = b.x - pl.x;
      let dy = b.y - pl.y;
      obs[k++] = (c * dx + s * dy) / this.diag;
      obs[k++] = (-s * dx + c * dy) / this.diag;
      obs[k++] = Math.sqrt(dx * dx + dy * dy) / this.diag;
      dx = gx - pl.x;
      dy = gy - pl.y;
      obs[k++] = (c * dx + s * dy) / this.diag;
      obs[k++] = (-s * dx + c * dy) / this.diag;
      obs[k++] = Math.sqrt(dx * dx + dy * dy) / this.diag;
    }
    return obs;
  }
}

export function obsSize(pps: number) {
  return 9 + 6 * 2 * pps + 6 * pps;
}

export const PLAYERS_PER_SIDE = 11;

export function ppsForMode(_mode: Mode) {
  return PLAYERS_PER_SIDE;
}
