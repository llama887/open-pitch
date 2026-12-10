// House bots: scripted reference controllers. Each one drives a whole team
// through the env's real action space (steer, throttle in {-1, 0, 1} per
// player). They are written once, in a canonical frame where the bot's own
// team attacks toward +x, and the runner rotates the world 180 degrees for the
// right-hand slot, as soccer.h does for team 1's observations.

import { BALL_RADIUS, MAX_SPEED, PLAYER_RADIUS, type SoccerEnv } from "./env";
import { clamp, datan2, makeRng, PI, wrapAngle } from "./dmath";

export interface PV {
  x: number;
  y: number;
  vx: number;
  vy: number;
  speed: number;
  heading: number;
  active: boolean;
}

export interface View {
  W: number;
  H: number;
  goalYMin: number;
  goalYMax: number;
  pps: number;
  me: PV[];
  opp: PV[];
  ball: { x: number; y: number; vx: number; vy: number };
  tick: number;
  maxSteps: number;
  us: number;
  them: number;
}

/** out[2i] = steer, out[2i+1] = throttle, each in {-1, 0, 1}. */
export type Controller = (v: View, out: Int8Array) => void;

export interface BotDef {
  id: string;
  name: string;
  /** Two-letter crest monogram. */
  mono: string;
  /** Crest hue, 0-360. */
  hue: number;
  blurb: string;
  /** Eval round this bot entered the ladder. */
  since: number;
  create(seed: number): Controller;
}

export function makeView(env: SoccerEnv, team: 0 | 1): View {
  const rot = team === 1;
  const W = env.W;
  const H = env.H;
  const pv = (i: number): PV => {
    const p = env.players[i];
    const active = true;
    return rot
      ? { x: W - p.x, y: H - p.y, vx: -p.vx, vy: -p.vy, speed: p.speed, heading: wrapAngle(p.heading + PI), active }
      : { x: p.x, y: p.y, vx: p.vx, vy: p.vy, speed: p.speed, heading: p.heading, active };
  };
  const me: PV[] = [];
  const opp: PV[] = [];
  for (let i = 0; i < env.pps; i++) {
    me.push(pv(team * env.pps + i));
    opp.push(pv((1 - team) * env.pps + i));
  }
  const b = env.ball;
  return {
    W, H, goalYMin: env.goalYMin, goalYMax: env.goalYMax, pps: env.pps, me, opp,
    ball: rot ? { x: W - b.x, y: H - b.y, vx: -b.vx, vy: -b.vy } : { x: b.x, y: b.y, vx: b.vx, vy: b.vy },
    tick: env.tick, maxSteps: env.maxSteps, us: env.scores[team], them: env.scores[1 - team],
  };
}

const REACH = PLAYER_RADIUS + BALL_RADIUS;

interface DriveOpts {
  /** Stop within this radius instead of driving through. */
  arrive?: number;
  /** Allow reversing onto targets that are behind and close. */
  reverse?: boolean;
  /** Cap on forward speed (for careful approaches). */
  maxSpeed?: number;
}

function drive(p: PV, tx: number, ty: number, out: Int8Array, i: number, o: DriveOpts = {}) {
  const dx = tx - p.x;
  const dy = ty - p.y;
  const dist = Math.sqrt(dx * dx + dy * dy);
  const ang = datan2(dy, dx);
  const err = wrapAngle(ang - p.heading);
  let steer = 0;
  let thr = 1;
  if (o.reverse && Math.abs(err) > 2.3 && dist < 70) {
    const back = wrapAngle(ang + PI - p.heading);
    steer = back > 0.08 ? 1 : back < -0.08 ? -1 : 0;
    thr = -1;
  } else {
    steer = err > 0.06 ? 1 : err < -0.06 ? -1 : 0;
    if (Math.abs(err) > 1.9 && p.speed > 45) thr = 0;
    if (o.arrive !== undefined) {
      if (dist < o.arrive) thr = p.speed > 6 ? -1 : 0;
      else if (dist < o.arrive * 3 && p.speed > dist * 1.1) thr = -1;
      if (dist < o.arrive) steer = 0;
    }
    if (o.maxSpeed !== undefined && p.speed > o.maxSpeed) thr = p.speed > o.maxSpeed + 8 ? -1 : 0;
  }
  out[2 * i] = steer;
  out[2 * i + 1] = thr;
}

function dist(ax: number, ay: number, bx: number, by: number) {
  const dx = ax - bx;
  const dy = ay - by;
  return Math.sqrt(dx * dx + dy * dy);
}

/** Where the ball will be roughly when this player can get there. */
function intercept(v: View, p: PV, lead = 1) {
  const d = dist(p.x, p.y, v.ball.x, v.ball.y);
  const t = clamp(d / (MAX_SPEED * 0.75), 0, 1.6) * lead;
  return {
    x: clamp(v.ball.x + v.ball.vx * t, BALL_RADIUS, v.W - BALL_RADIUS),
    y: clamp(v.ball.y + v.ball.vy * t, BALL_RADIUS, v.H - BALL_RADIUS),
  };
}

/** Get behind the ball relative to (gx, gy) and push it there. */
function dribble(v: View, p: PV, out: Int8Array, i: number, gx: number, gy: number, lead = 1) {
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
  let tx: number;
  let ty: number;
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

function goalCentre(v: View) {
  return { x: v.W + 6, y: (v.goalYMin + v.goalYMax) / 2 };
}

function keeper(v: View, p: PV, out: Int8Array, i: number, depth = 34, sweep = 0.26) {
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

function idle(out: Int8Array, i: number, p: PV) {
  out[2 * i] = 0;
  out[2 * i + 1] = p.speed > 4 ? -1 : 0;
}

function nearestToBall(v: View, exclude: Set<number>, bias?: { idx: number; bonus: number }) {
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

export const BOTS: BotDef[] = [
  {
    id: "random",
    name: "Random",
    mono: "RN",
    hue: 210,
    blurb: "Uniform random steer and throttle, held for 6 to 14 ticks. A floor reference: it sits outside the group the scale is centred on.",
    since: 1,
    create(seed) {
      const rng = makeRng(seed);
      const s: number[] = [];
      const t: number[] = [];
      const left: number[] = [];
      return (v, out) => {
        for (let i = 0; i < v.pps; i++) {
          if (!(left[i]! > 0)) {
            s[i] = Math.floor(rng() * 3) - 1;
            t[i] = Math.floor(rng() * 3) - 1;
            left[i] = 6 + Math.floor(rng() * 9);
          }
          left[i]!--;
          out[2 * i] = s[i]!;
          out[2 * i + 1] = t[i]!;
        }
      };
    },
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
    },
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
    },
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
    },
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
        const clearer = nearestToBall(v, new Set([0]));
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
          const ty = n <= 0 ? v.ball.y : v.goalYMin - 20 + (span * (slot + 0.5)) / Math.max(1, n);
          slot++;
          drive(p, lineX, clamp(ty * 0.6 + v.ball.y * 0.4, PLAYER_RADIUS, v.H - PLAYER_RADIUS), out, i, { arrive: 12, reverse: true });
        }
      };
    },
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
    },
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
        const a1 = nearestToBall(v, new Set([0]));
        const a2 = v.pps > 3 ? nearestToBall(v, new Set([0, a1])) : -1;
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
    },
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
          attacker = nearestToBall(v, new Set([0]), { idx: attacker, bonus: 25 });
          support = v.pps > 2 ? nearestToBall(v, new Set([0, attacker])) : -1;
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
    },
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
        // Aim at the side of the goal mouth the opposing keeper is not covering.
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
          // The chosen attacker aims; everyone else presses with a longer lead so they meet the ball rather than chase it.
          if (i === attacker) dribble(v, p, out, i, gx, gy, 1.25);
          else dribble(v, p, out, i, gx, v.H / 2, 1.4);
        }
      };
    },
  },
];

export const BOT_BY_ID: Record<string, BotDef> = Object.fromEntries(BOTS.map((b) => [b.id, b]));
