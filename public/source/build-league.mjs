// Open Pitch league generator. Usage: node build-league.mjs --out ./open-pitch-data

// scripts/build-league.ts
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// src/sim/dmath.ts
var PI = 3.141592653589793;
var TWO_PI = 2 * PI;
var HALF_PI = PI / 2;
function wrapAngle(a) {
  while (a <= -PI) a += TWO_PI;
  while (a > PI) a -= TWO_PI;
  return a;
}
function dsin(x) {
  x = x - TWO_PI * Math.floor((x + PI) / TWO_PI);
  if (x > HALF_PI) x = PI - x;
  else if (x < -HALF_PI) x = -PI - x;
  const x2 = x * x;
  return x * (1 + x2 * (-1 / 6 + x2 * (1 / 120 + x2 * (-1 / 5040 + x2 * (1 / 362880 + x2 * (-1 / 39916800 + x2 * (1 / 6227020800)))))));
}
function dcos(x) {
  return dsin(x + HALF_PI);
}
function datan(x) {
  let sign = 1;
  if (x < 0) {
    x = -x;
    sign = -1;
  }
  let inv = false;
  if (x > 1) {
    x = 1 / x;
    inv = true;
  }
  x = x / (1 + Math.sqrt(1 + x * x));
  x = x / (1 + Math.sqrt(1 + x * x));
  const x2 = x * x;
  let r = x * (1 - x2 * (1 / 3 - x2 * (1 / 5 - x2 * (1 / 7 - x2 * (1 / 9 - x2 * (1 / 11 - x2 * (1 / 13 - x2 / 15)))))));
  r *= 4;
  if (inv) r = HALF_PI - r;
  return sign * r;
}
function datan2(y, x) {
  if (x > 0) return datan(y / x);
  if (x < 0) return y >= 0 ? datan(y / x) + PI : datan(y / x) - PI;
  if (y > 0) return HALF_PI;
  if (y < 0) return -HALF_PI;
  return 0;
}
function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}
function makeRng(seed) {
  let a = seed >>> 0;
  return () => {
    a = a + 1831565813 >>> 0;
    let t = a;
    t = Math.imul(t ^ t >>> 15, t | 1);
    t ^= t + Math.imul(t ^ t >>> 7, t | 61);
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}
function hashSeed(...parts) {
  let h = 2166136261 >>> 0;
  const s = parts.join("|");
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

// src/sim/env.ts
var PLAYER_RADIUS = 18;
var BALL_RADIUS = 8;
var PLAYER_MASS = 2.4;
var BALL_MASS = 0.35;
var MAX_SPEED = 70;
var MIN_SPEED = -50;
var MAX_BALL_SPEED = 2 * MAX_SPEED;
var GOAL_LIMIT = 2;
var MAX_BALL_BOUNCES = 100;
var DEFAULT_PARAMS = {
  maxSteps: 3e3,
  accel: 120,
  turnRate: 2.6,
  playerFriction: 0.65,
  ballFriction: 0.05,
  restitution: 0.92,
  dt: 0.05
};
var SoccerEnv = class {
  pps;
  numPlayers;
  scale;
  W;
  H;
  goalDepth;
  goalYMin;
  goalYMax;
  diag;
  maxSteps;
  p = DEFAULT_PARAMS;
  players = [];
  ball = { x: 0, y: 0, vx: 0, vy: 0 };
  prevPlayers = [];
  prevBall = { x: 0, y: 0 };
  scores = [0, 0];
  ballBounces = [0, 0];
  tick = 0;
  done = false;
  winner = -1;
  events = [];
  /** Shaped reward per slot this step, as in the C env (goal + ball progress + outcome). */
  rewards = [0, 0];
  returns = [0, 0];
  rng;
  constructor(opts) {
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
  randf(lo, hi) {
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
  setVel(pl) {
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
        bx = xMin + (fbx[i] ?? 0) * (xMax - xMin);
        by = yMin + (fby[i] ?? 0) * (yMax - yMin);
      }
      const h = this.randf(-PI, PI);
      const v = this.randf(0, MAX_SPEED * 0.2);
      const a = this.players[i];
      const b = this.players[this.pps + i];
      a.x = bx;
      a.y = by;
      a.speed = v;
      a.heading = h;
      b.x = this.W - bx;
      b.y = by;
      b.speed = v;
      b.heading = wrapAngle(h + PI);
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
  collide(a, am, ar, b, bm, br) {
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
    const imp = -(1 + this.p.restitution) * rvn / is;
    a.vx -= imp * nx * ia;
    a.vy -= imp * ny * ia;
    b.vx += imp * nx * ib;
    b.vy += imp * ny * ib;
    return true;
  }
  reproject(pl) {
    pl.speed = clamp(pl.vx * dcos(pl.heading) + pl.vy * dsin(pl.heading), MIN_SPEED, MAX_SPEED);
    this.setVel(pl);
  }
  /**
   * Advance one tick. `actions[slot]` holds 2*pps ints in {0,1,2} laid out as
   * [steer_0, throttle_0, steer_1, throttle_1, ...] exactly like the C env.
   */
  step(actions) {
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
    let scorer = -1;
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
      const progress = 0.141525581 * (ball.x - prevBallX) / this.W;
      this.reward(0, progress);
      this.reward(1, -progress);
    }
    if (this.tick >= this.maxSteps) {
      const w = this.scores[0] > this.scores[1] ? 0 : this.scores[1] > this.scores[0] ? 1 : -1;
      if (w !== -1) {
        this.reward(w, 1);
        this.reward(1 - w, -1);
      }
      this.finish(w);
    }
  }
  reward(slot, r) {
    this.rewards[slot] += r;
    this.returns[slot] += r;
  }
  finish(w) {
    this.done = true;
    this.winner = w;
  }
  /**
   * compute_observations from soccer.h for one slot. Length is
   * 4 + 5 + 6 * (2 * pps) + 6 * pps (207 for 11v11).
   */
  observe(team, out) {
    const size = 9 + 6 * this.numPlayers + 6 * this.pps;
    const obs = out ?? new Float32Array(size);
    const opp = 1 - team;
    const flip = team === 0 ? 1 : -1;
    const { W, H } = this;
    let k = 0;
    const b = this.ball;
    obs[k++] = flip * (2 * b.x / W - 1);
    obs[k++] = flip * (2 * b.y / H - 1);
    obs[k++] = flip * b.vx / MAX_SPEED;
    obs[k++] = flip * b.vy / MAX_SPEED;
    obs[k++] = this.tick / this.maxSteps;
    obs[k++] = this.scores[team] / GOAL_LIMIT;
    obs[k++] = this.scores[opp] / GOAL_LIMIT;
    obs[k++] = this.ballBounces[team] / MAX_BALL_BOUNCES;
    obs[k++] = this.ballBounces[opp] / MAX_BALL_BOUNCES;
    for (let side = 0; side < 2; side++) {
      const owner = side === 0 ? team : opp;
      for (let i = 0; i < this.pps; i++) {
        const pl = this.players[owner * this.pps + i];
        obs[k++] = flip * (2 * pl.x / W - 1);
        obs[k++] = flip * (2 * pl.y / H - 1);
        obs[k++] = flip * pl.vx / MAX_SPEED;
        obs[k++] = flip * pl.vy / MAX_SPEED;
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
};
var PLAYERS_PER_SIDE = 11;
function ppsForMode(_mode) {
  return PLAYERS_PER_SIDE;
}

// src/sim/bots.ts
function makeView(env, team) {
  const rot = team === 1;
  const W = env.W;
  const H = env.H;
  const pv = (i) => {
    const p = env.players[i];
    const active = true;
    return rot ? { x: W - p.x, y: H - p.y, vx: -p.vx, vy: -p.vy, speed: p.speed, heading: wrapAngle(p.heading + PI), active } : { x: p.x, y: p.y, vx: p.vx, vy: p.vy, speed: p.speed, heading: p.heading, active };
  };
  const me = [];
  const opp = [];
  for (let i = 0; i < env.pps; i++) {
    me.push(pv(team * env.pps + i));
    opp.push(pv((1 - team) * env.pps + i));
  }
  const b = env.ball;
  return {
    W,
    H,
    goalYMin: env.goalYMin,
    goalYMax: env.goalYMax,
    pps: env.pps,
    me,
    opp,
    ball: rot ? { x: W - b.x, y: H - b.y, vx: -b.vx, vy: -b.vy } : { x: b.x, y: b.y, vx: b.vx, vy: b.vy },
    tick: env.tick,
    maxSteps: env.maxSteps,
    us: env.scores[team],
    them: env.scores[1 - team]
  };
}
var REACH = PLAYER_RADIUS + BALL_RADIUS;
function drive(p, tx, ty, out, i, o = {}) {
  const dx = tx - p.x;
  const dy = ty - p.y;
  const dist2 = Math.sqrt(dx * dx + dy * dy);
  const ang = datan2(dy, dx);
  const err = wrapAngle(ang - p.heading);
  let steer = 0;
  let thr = 1;
  if (o.reverse && Math.abs(err) > 2.3 && dist2 < 70) {
    const back = wrapAngle(ang + PI - p.heading);
    steer = back > 0.08 ? 1 : back < -0.08 ? -1 : 0;
    thr = -1;
  } else {
    steer = err > 0.06 ? 1 : err < -0.06 ? -1 : 0;
    if (Math.abs(err) > 1.9 && p.speed > 45) thr = 0;
    if (o.arrive !== void 0) {
      if (dist2 < o.arrive) thr = p.speed > 6 ? -1 : 0;
      else if (dist2 < o.arrive * 3 && p.speed > dist2 * 1.1) thr = -1;
      if (dist2 < o.arrive) steer = 0;
    }
    if (o.maxSpeed !== void 0 && p.speed > o.maxSpeed) thr = p.speed > o.maxSpeed + 8 ? -1 : 0;
  }
  out[2 * i] = steer;
  out[2 * i + 1] = thr;
}
function dist(ax, ay, bx, by) {
  const dx = ax - bx;
  const dy = ay - by;
  return Math.sqrt(dx * dx + dy * dy);
}
function intercept(v, p, lead = 1) {
  const d = dist(p.x, p.y, v.ball.x, v.ball.y);
  const t = clamp(d / (MAX_SPEED * 0.75), 0, 1.6) * lead;
  return {
    x: clamp(v.ball.x + v.ball.vx * t, BALL_RADIUS, v.W - BALL_RADIUS),
    y: clamp(v.ball.y + v.ball.vy * t, BALL_RADIUS, v.H - BALL_RADIUS)
  };
}
function dribble(v, p, out, i, gx, gy, lead = 1) {
  const b = intercept(v, p, lead);
  let dx = gx - b.x;
  let dy = gy - b.y;
  const dn = Math.sqrt(dx * dx + dy * dy) || 1;
  dx /= dn;
  dy /= dn;
  const rx = p.x - b.x;
  const ry = p.y - b.y;
  const along = rx * dx + ry * dy;
  const lat = -rx * dy + ry * dx;
  let tx;
  let ty;
  if (along > -REACH * 0.55) {
    const side = lat >= 0 ? 1 : -1;
    tx = b.x - dx * (REACH + 18) + -dy * side * (REACH + 12);
    ty = b.y - dy * (REACH + 18) + dx * side * (REACH + 12);
  } else if (Math.abs(lat) > REACH * 0.5) {
    tx = b.x - dx * (REACH + 4);
    ty = b.y - dy * (REACH + 4);
  } else {
    tx = b.x + dx * 30;
    ty = b.y + dy * 30;
  }
  tx = clamp(tx, PLAYER_RADIUS, v.W - PLAYER_RADIUS);
  ty = clamp(ty, PLAYER_RADIUS, v.H - PLAYER_RADIUS);
  drive(p, tx, ty, out, i, { reverse: true });
}
function goalCentre(v) {
  return { x: v.W + 6, y: (v.goalYMin + v.goalYMax) / 2 };
}
function keeper(v, p, out, i, depth = 34, sweep = 0.26) {
  const gy = v.H / 2;
  const b = v.ball;
  if (b.x < v.W * sweep && dist(p.x, p.y, b.x, b.y) < 70) {
    const g = goalCentre(v);
    dribble(v, p, out, i, g.x, g.y);
    return;
  }
  const t = clamp((b.y - gy) / (v.W * 0.5), -1, 1);
  const ty = clamp(gy + t * (v.goalYMax - v.goalYMin) * 0.9, v.goalYMin + 6, v.goalYMax - 6);
  drive(p, PLAYER_RADIUS + depth, ty, out, i, { arrive: 10, reverse: true });
}
function idle(out, i, p) {
  out[2 * i] = 0;
  out[2 * i + 1] = p.speed > 4 ? -1 : 0;
}
function nearestToBall(v, exclude, bias) {
  let best = -1;
  let bestD = Infinity;
  for (let i = 0; i < v.pps; i++) {
    if (exclude.has(i) || !v.me[i].active) continue;
    let d = dist(v.me[i].x, v.me[i].y, v.ball.x, v.ball.y);
    if (bias && bias.idx === i) d -= bias.bonus;
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  return best;
}
var BOTS = [
  {
    id: "random",
    name: "Random",
    mono: "RN",
    hue: 210,
    blurb: "Uniform random steer and throttle, held for 6 to 14 ticks. A floor reference: it sits outside the group the scale is centred on.",
    since: 1,
    create(seed) {
      const rng = makeRng(seed);
      const s = [];
      const t = [];
      const left = [];
      return (v, out) => {
        for (let i = 0; i < v.pps; i++) {
          if (!(left[i] > 0)) {
            s[i] = Math.floor(rng() * 3) - 1;
            t[i] = Math.floor(rng() * 3) - 1;
            left[i] = 6 + Math.floor(rng() * 9);
          }
          left[i]--;
          out[2 * i] = s[i];
          out[2 * i + 1] = t[i];
        }
      };
    }
  },
  {
    id: "swarm",
    name: "Swarm",
    mono: "SW",
    hue: 28,
    blurb: "Every player runs straight at the ball. Kids' football: lots of contact, little direction.",
    since: 1,
    create() {
      return (v, out) => {
        for (let i = 0; i < v.pps; i++) drive(v.me[i], v.ball.x, v.ball.y, out, i);
      };
    }
  },
  {
    id: "striker",
    name: "Striker",
    mono: "ST",
    hue: 350,
    blurb: "Every player circles behind the ball and pushes it at the goal. No one stays home.",
    since: 1,
    create() {
      return (v, out) => {
        const g = goalCentre(v);
        for (let i = 0; i < v.pps; i++) dribble(v, v.me[i], out, i, g.x, g.y);
      };
    }
  },
  {
    id: "keeper-striker",
    name: "Keeper + Striker",
    mono: "KS",
    hue: 160,
    blurb: "Player 0 tends goal and sweeps loose balls; the rest attack like Striker.",
    since: 1,
    create() {
      return (v, out) => {
        const g = goalCentre(v);
        keeper(v, v.me[0], out, 0);
        for (let i = 1; i < v.pps; i++) dribble(v, v.me[i], out, i, g.x, g.y);
      };
    }
  },
  {
    id: "wall",
    name: "Wall",
    mono: "WL",
    hue: 260,
    blurb: "Parks a line between ball and goal. One defender clears; nobody commits forward.",
    since: 1,
    create() {
      return (v, out) => {
        const g = goalCentre(v);
        const clearer = nearestToBall(v, /* @__PURE__ */ new Set([0]));
        keeper(v, v.me[0], out, 0, 30, 0.2);
        const lineX = clamp(v.ball.x - 80, 70, v.W * 0.34);
        let slot = 0;
        const n = v.pps - 2;
        for (let i = 1; i < v.pps; i++) {
          const p = v.me[i];
          if (i === clearer && v.ball.x < v.W * 0.55) {
            dribble(v, p, out, i, g.x, g.y);
            continue;
          }
          const span = v.goalYMax - v.goalYMin + 40;
          const ty = n <= 0 ? v.ball.y : v.goalYMin - 20 + span * (slot + 0.5) / Math.max(1, n);
          slot++;
          drive(p, lineX, clamp(ty * 0.6 + v.ball.y * 0.4, PLAYER_RADIUS, v.H - PLAYER_RADIUS), out, i, { arrive: 12, reverse: true });
        }
      };
    }
  },
  {
    id: "bully",
    name: "Bully",
    mono: "BL",
    hue: 0,
    blurb: "Enforcers ram whichever opponent is nearest the ball; the rest push forward. Legal in 2D, a foul magnet on legs.",
    since: 1,
    create() {
      return (v, out) => {
        const g = goalCentre(v);
        const enforcers = v.pps >= 5 ? 2 : 1;
        let target = 0;
        let best = Infinity;
        for (let j = 0; j < v.pps; j++) {
          if (!v.opp[j].active) continue;
          const d = dist(v.opp[j].x, v.opp[j].y, v.ball.x, v.ball.y);
          if (d < best) {
            best = d;
            target = j;
          }
        }
        for (let i = 0; i < v.pps; i++) {
          const p = v.me[i];
          if (i < enforcers) {
            const o = v.opp[(target + i) % v.pps];
            drive(p, o.x + o.vx * 0.25, o.y + o.vy * 0.25, out, i);
          } else dribble(v, p, out, i, g.x, g.y);
        }
      };
    }
  },
  {
    id: "counter",
    name: "Counter",
    mono: "CT",
    hue: 190,
    blurb: "Sits deep and compact, then springs the two nearest players once the ball crosses into its half.",
    since: 1,
    create() {
      return (v, out) => {
        const g = goalCentre(v);
        const defending = v.ball.x < v.W * 0.48;
        const a1 = nearestToBall(v, /* @__PURE__ */ new Set([0]));
        const a2 = v.pps > 3 ? nearestToBall(v, /* @__PURE__ */ new Set([0, a1])) : -1;
        keeper(v, v.me[0], out, 0, 30, 0.24);
        let k = 0;
        for (let i = 1; i < v.pps; i++) {
          const p = v.me[i];
          if (defending && (i === a1 || i === a2)) {
            dribble(v, p, out, i, g.x, g.y);
            continue;
          }
          if (!defending && i === a1 && v.ball.x < v.W * 0.62) {
            dribble(v, p, out, i, g.x, g.y);
            continue;
          }
          const ty = v.H * (0.3 + 0.4 * ((k + 0.5) / Math.max(1, v.pps - 1)));
          k++;
          drive(p, v.W * 0.2, ty * 0.7 + v.ball.y * 0.3, out, i, { arrive: 14, reverse: true });
        }
      };
    }
  },
  {
    id: "zonal",
    name: "Zonal",
    mono: "ZN",
    hue: 48,
    blurb: "Role assignment every 10 ticks: one attacker, one support trailing the play, a keeper, and zones that shift with the ball.",
    since: 1,
    create() {
      let attacker = -1;
      let support = -1;
      return (v, out) => {
        const g = goalCentre(v);
        if (v.tick % 10 === 0 || attacker < 0 || !v.me[attacker]?.active) {
          attacker = nearestToBall(v, /* @__PURE__ */ new Set([0]), { idx: attacker, bonus: 25 });
          support = v.pps > 2 ? nearestToBall(v, /* @__PURE__ */ new Set([0, attacker])) : -1;
        }
        keeper(v, v.me[0], out, 0);
        let z = 0;
        for (let i = 1; i < v.pps; i++) {
          const p = v.me[i];
          if (i === attacker) dribble(v, p, out, i, g.x, g.y);
          else if (i === support) {
            const side = v.ball.y < v.H / 2 ? 1 : -1;
            drive(p, clamp(v.ball.x - 90, 60, v.W - 60), clamp(v.ball.y + side * 70, 30, v.H - 30), out, i, { arrive: 16, reverse: true });
          } else {
            const lanes = Math.max(1, v.pps - 3);
            const ty = v.H * ((z + 0.5) / lanes);
            const tx = clamp(v.ball.x * 0.55 + v.W * 0.12, 70, v.W * 0.7);
            z++;
            drive(p, tx, ty, out, i, { arrive: 16, reverse: true });
          }
          if (!p.active) idle(out, i, p);
        }
      };
    }
  },
  {
    id: "zonal-v2",
    name: "Zonal v2",
    mono: "Z2",
    hue: 72,
    blurb: "Keeper plus a pressing unit: picks the attacker by time-to-ball and facing, leads the ball's velocity, and aims away from the opposing keeper.",
    since: 4,
    create() {
      let attacker = -1;
      return (v, out) => {
        let oppKeeperY = v.H / 2;
        let best = Infinity;
        for (const o of v.opp) {
          const d = v.W - o.x;
          if (d < best) {
            best = d;
            oppKeeperY = o.y;
          }
        }
        const mouth = v.goalYMax - v.goalYMin;
        const aimY = oppKeeperY > v.H / 2 ? v.goalYMin + mouth * 0.22 : v.goalYMax - mouth * 0.22;
        const gx = v.W + 6;
        const gy = v.ball.x > v.W * 0.62 ? aimY : v.H / 2;
        if (v.tick % 8 === 0 || attacker < 0 || !v.me[attacker]?.active) {
          let bestT = Infinity;
          let pick = -1;
          for (let i = 1; i < v.pps; i++) {
            const p = v.me[i];
            if (!p.active) continue;
            const b = intercept(v, p, 1.2);
            const d = dist(p.x, p.y, b.x, b.y);
            const facing = Math.abs(wrapAngle(datan2(b.y - p.y, b.x - p.x) - p.heading));
            const behind = p.x < b.x ? 0 : 30;
            const cost = d + facing * 18 + behind - (i === attacker ? 30 : 0);
            if (cost < bestT) {
              bestT = cost;
              pick = i;
            }
          }
          attacker = pick;
        }
        keeper(v, v.me[0], out, 0);
        for (let i = 1; i < v.pps; i++) {
          const p = v.me[i];
          if (i === attacker) dribble(v, p, out, i, gx, gy, 1.25);
          else dribble(v, p, out, i, gx, v.H / 2, 1.4);
        }
      };
    }
  }
];
var BOT_BY_ID = Object.fromEntries(BOTS.map((b) => [b.id, b]));

// src/sim/match.ts
var MatchRunner = class {
  env;
  spec;
  ctrl;
  raw;
  act;
  /** Optional manual override for slot 0 player 0: [steer, throttle] in {-1,0,1}. */
  human = null;
  constructor(spec) {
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
      this.ctrl[s](makeView(env, s), raw);
      for (let k = 0; k < raw.length; k++) this.act[s][k] = raw[k] + 1;
    }
    if (this.human) {
      this.act[0][0] = this.human[0] + 1;
      this.act[0][1] = this.human[1] + 1;
    }
    env.step(this.act);
  }
  result() {
    const e = this.env;
    return { score: [e.scores[0], e.scores[1]], winner: e.winner, steps: e.tick, events: e.events.slice() };
  }
};
function runMatch(spec) {
  const r = new MatchRunner(spec);
  while (!r.env.done) r.step();
  return r.result();
}

// src/league/rating.ts
function fitBradleyTerry(n, games, prior = 2, iters = 2e3) {
  const p = new Array(n).fill(1);
  const W = new Array(n).fill(0.5 * prior);
  const pairs = /* @__PURE__ */ new Map();
  for (const g of games) {
    W[g.a] += g.s;
    W[g.b] += 1 - g.s;
    const key = g.a < g.b ? g.a * n + g.b : g.b * n + g.a;
    pairs.set(key, (pairs.get(key) ?? 0) + 1);
  }
  const list = [...pairs.entries()].map(([k, c]) => [Math.floor(k / n), k % n, c]);
  for (let it = 0; it < iters; it++) {
    const denom = new Array(n).fill(0);
    for (let i = 0; i < n; i++) denom[i] = prior / (p[i] + 1);
    for (const [i, j, c] of list) {
      const d = c / (p[i] + p[j]);
      denom[i] += d;
      denom[j] += d;
    }
    let delta = 0;
    for (let i = 0; i < n; i++) {
      const next = W[i] / denom[i];
      delta = Math.max(delta, Math.abs(Math.log(next / p[i])));
      p[i] = next;
    }
    if (delta < 1e-10) break;
  }
  return p.map((x) => 400 * Math.log(x) / Math.LN10);
}
function centre(raw, ref, value = 1500) {
  const m = ref.reduce((t, i) => t + raw[i], 0) / ref.length;
  return raw.map((r) => r - m + value);
}
function robustRanks(refits, members) {
  const out = /* @__PURE__ */ new Map();
  for (const i of members) {
    let above = 0;
    for (const j of members) {
      if (i === j) continue;
      const [lo] = percentile95(refits.map((r) => r[j] - r[i]));
      if (lo > 0) above++;
    }
    out.set(i, above + 1);
  }
  return out;
}
function bootstrapRefits(n, clusters, scale, samples = 200, seed = 7) {
  const rng = makeRng(seed);
  const out = [];
  for (let s = 0; s < samples; s++) {
    const res = [];
    for (let k = 0; k < clusters.length; k++) res.push(...clusters[Math.floor(rng() * clusters.length)]);
    out.push(scale(fitBradleyTerry(n, res, 2, 400)));
  }
  return out;
}
function percentile95(values) {
  const d = values.slice().sort((x, y) => x - y);
  return [d[Math.floor(0.025 * (d.length - 1))], d[Math.ceil(0.975 * (d.length - 1))]];
}
function expectedScore(ra, rb) {
  return 1 / (1 + Math.pow(10, (rb - ra) / 400));
}

// scripts/build-league.ts
var ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
var outFlag = process.argv.indexOf("--out");
var OUT = outFlag > 0 ? process.argv[outFlag + 1] : null;
var ROUNDS = 10;
var GAMES_PER_PAIR_PER_ROUND = 8;
function sourceHash() {
  if (true) return "48c2de8a059d";
  const files = ["src/sim/dmath.ts", "src/sim/env.ts", "src/sim/bots.ts", "src/sim/match.ts", "src/league/rating.ts", "scripts/build-league.ts"];
  const h = createHash("sha256");
  for (const f of files) h.update(readFileSync(join(ROOT, f), "utf8").replace(/\r/g, ""));
  return h.digest("hex").slice(0, 12);
}
var PROVISIONAL_GAMES = 30;
var REFERENCE = BOTS.filter((b) => b.since === 1 && b.id !== "random").map((b) => b.id);
var TRACKS = ["pufferfootball"];
var MODES = ["11v11"];
function runBoard(track, mode) {
  const board = `${track}-${mode}`;
  const short = `pf${mode.split("v")[0]}`;
  const ids = BOTS.map((b) => b.id);
  const idx = new Map(ids.map((id, i) => [id, i]));
  const matches = [];
  let k = 0;
  for (let r = 1; r <= ROUNDS; r++) {
    const active = BOTS.filter((b) => b.since <= r).map((b) => b.id);
    const pairs = [];
    for (let i = 0; i < active.length; i++) for (let j = i + 1; j < active.length; j++) pairs.push([active[i], active[j]]);
    const order = pairs.map((p) => ({ p, k: hashSeed(board, r, "order", p[0], p[1]) })).sort((x, y) => x.k - y.k).map((x) => x.p);
    for (const [pi, pj] of order) {
      {
        const active_i = pi, active_j = pj;
        const seed = hashSeed(board, r, active_i, active_j);
        for (let g = 0; g < GAMES_PER_PAIR_PER_ROUND; g++) {
          const [a, b] = g % 2 === 0 ? [active_i, active_j] : [active_j, active_i];
          const res = runMatch({ track, mode, a, b, seed: seed + Math.floor(g / 2) });
          k++;
          matches.push({
            id: `${short}-${String(r).padStart(2, "0")}-${String(k).padStart(4, "0")}`,
            r,
            a,
            b,
            seed: seed + Math.floor(g / 2),
            s: res.score,
            steps: res.steps,
            g: res.events.filter((e) => e.type === "goal").map((e) => [e.t, e.slot])
          });
        }
      }
    }
  }
  const toGame = (m) => ({
    a: idx.get(m.a),
    b: idx.get(m.b),
    s: m.s[0] > m.s[1] ? 1 : m.s[0] < m.s[1] ? 0 : 0.5
  });
  const n = ids.length;
  const ref = REFERENCE.map((id) => idx.get(id));
  const scale = (raw) => centre(raw, ref, 1500);
  const history = ids.map(() => []);
  for (let r = 1; r <= ROUNDS; r++) {
    const elo2 = scale(fitBradleyTerry(n, matches.filter((m) => m.r <= r).map(toGame)));
    ids.forEach((_, i) => history[i].push(BOTS[i].since <= r ? Math.round(elo2[i]) : null));
  }
  const clustersUpTo = (round) => {
    const map = /* @__PURE__ */ new Map();
    for (const m of matches) {
      if (m.r > round) continue;
      const key = `${m.r}|${m.seed}|${[m.a, m.b].sort().join("/")}`;
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(toGame(m));
    }
    return [...map.values()];
  };
  const elo = scale(fitBradleyTerry(n, matches.map(toGame)));
  const refits = bootstrapRefits(n, clustersUpTo(ROUNDS), scale, 300, hashSeed(board, "ci"));
  const ci = ids.map((_, i) => percentile95(refits.map((r) => r[i])));
  const members = (round) => ids.map((_, i) => i).filter((i) => BOTS[i].since <= round);
  const rankNow = robustRanks(refits, members(ROUNDS));
  const rankRange = /* @__PURE__ */ new Map();
  for (const i of members(ROUNDS)) {
    let ahead = 0, behind = 0;
    for (const j of members(ROUNDS)) {
      if (i === j) continue;
      const [lo, hi] = percentile95(refits.map((r) => r[j] - r[i]));
      if (lo > 0) ahead++;
      if (hi < 0) behind++;
    }
    rankRange.set(i, [ahead + 1, members(ROUNDS).length - behind]);
  }
  const rankPrev = robustRanks(bootstrapRefits(n, clustersUpTo(ROUNDS - 1), scale, 200, hashSeed(board, "ci-prev")), members(ROUNDS - 1));
  const standings = BOTS.map((bot, i) => {
    let w = 0, d = 0, l = 0, gf = 0, ga = 0;
    const form = [];
    let games = 0;
    for (const m of matches) {
      if (m.a !== bot.id && m.b !== bot.id) continue;
      const slot = m.a === bot.id ? 0 : 1;
      games++;
      const mine = m.s[slot];
      const theirs = m.s[1 - slot];
      gf += mine;
      ga += theirs;
      const res = mine > theirs ? "W" : mine < theirs ? "L" : "D";
      if (res === "W") w++;
      else if (res === "L") l++;
      else d++;
      form.push(res);
    }
    return {
      id: bot.id,
      name: bot.name,
      mono: bot.mono,
      hue: bot.hue,
      blurb: bot.blurb,
      since: bot.since,
      rank: rankNow.get(i),
      rankLo: rankRange.get(i)?.[0] ?? rankNow.get(i),
      rankHi: rankRange.get(i)?.[1] ?? rankNow.get(i),
      prevRank: rankPrev.get(i) ?? null,
      elo: Math.round(elo[i]),
      lo: Math.round(ci[i][0]),
      hi: Math.round(ci[i][1]),
      games,
      w,
      d,
      l,
      gf,
      ga,
      form: form.slice(-5),
      history: history[i],
      provisional: games < PROVISIONAL_GAMES,
      gapNext: null
    };
  }).sort((x, y) => y.elo - x.elo);
  for (let k2 = 0; k2 < standings.length - 1; k2++) {
    const i = idx.get(standings[k2].id);
    const j = idx.get(standings[k2 + 1].id);
    const diffs = refits.map((r) => r[i] - r[j]);
    const [lo, hi] = percentile95(diffs);
    standings[k2].gapNext = { lo: Math.round(lo), hi: Math.round(hi), p: +(diffs.filter((d) => d > 0).length / diffs.length).toFixed(3) };
  }
  const h2h = {};
  for (const row of ids) {
    h2h[row] = {};
    for (const col of ids) {
      if (row === col) continue;
      let s = 0, g = 0;
      for (const m of matches) {
        if (m.a === row && m.b === col) {
          g++;
          s += m.s[0] > m.s[1] ? 1 : m.s[0] === m.s[1] ? 0.5 : 0;
        } else if (m.a === col && m.b === row) {
          g++;
          s += m.s[1] > m.s[0] ? 1 : m.s[0] === m.s[1] ? 0.5 : 0;
        }
      }
      const er = elo[idx.get(row)];
      const ec = elo[idx.get(col)];
      h2h[row][col] = { score: g ? +(s / g).toFixed(3) : 0, games: g, expected: +expectedScore(er, ec).toFixed(3) };
    }
  }
  const goals = matches.reduce((t, m) => t + m.s[0] + m.s[1], 0);
  const draws = matches.filter((m) => m.s[0] === m.s[1]).length;
  const timeouts = matches.filter((m) => m.steps >= 3e3).length;
  const summary = {
    id: board,
    track,
    mode,
    rounds: ROUNDS,
    matches: matches.length,
    goalsPerMatch: +(goals / matches.length).toFixed(2),
    drawRate: +(draws / matches.length).toFixed(3),
    timeoutRate: +(timeouts / matches.length).toFixed(3),
    avgSeconds: +(matches.reduce((t, m) => t + m.steps, 0) / matches.length * 0.05).toFixed(1),
    standings,
    h2h,
    // One match per pairing from the latest round (the first side of each seed), in schedule order.
    recent: (() => {
      const seen = /* @__PURE__ */ new Set();
      const out = [];
      for (const m of matches.filter((x) => x.r === ROUNDS).reverse()) {
        const key = [m.a, m.b].sort().join("/");
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(m);
      }
      return out.slice(0, 12);
    })()
  };
  return { summary, matches };
}
var t0 = performance.now();
var boards = {};
var dataDir = OUT ?? join(ROOT, "src/data");
var matchDir = OUT ?? join(ROOT, "public/data");
mkdirSync(dataDir, { recursive: true });
mkdirSync(matchDir, { recursive: true });
for (const track of TRACKS) {
  for (const mode of MODES) {
    const { summary, matches } = runBoard(track, mode);
    boards[summary.id] = summary;
    writeFileSync(join(matchDir, `${summary.id}.json`), JSON.stringify(matches));
    const top = summary.standings.slice(0, 4).map((s) => `#${s.rank} ${s.name} ${s.elo} [${s.lo},${s.hi}]`).join(", ");
    console.log(`${summary.id.padEnd(20)} ${summary.matches} matches  top: ${top}`);
  }
}
var data = {
  generatedAt: (/* @__PURE__ */ new Date()).toISOString(),
  sourceHash: sourceHash(),
  gamesPerPairPerRound: GAMES_PER_PAIR_PER_ROUND,
  season: "Preview season",
  rounds: ROUNDS,
  boards
};
writeFileSync(join(dataDir, "league.json"), JSON.stringify(data, null, 1));
console.log(`sourceHash ${data.sourceHash}`);
console.log(`done in ${((performance.now() - t0) / 1e3).toFixed(1)}s`);
