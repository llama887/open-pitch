import type { SoccerEnv } from "./env";

export interface PlayerFrame {
  x: number;
  y: number;
  h: number;
  v: number;
}

/** A renderable snapshot of one tick. Renderers interpolate between two of these. */
export interface Frame {
  t: number;
  players: PlayerFrame[];
  ball: { x: number; y: number; vx: number; vy: number };
  score: [number, number];
}

export interface FieldGeom {
  W: number;
  H: number;
  pps: number;
  goalYMin: number;
  goalYMax: number;
  goalDepth: number;
}

export function geomOf(env: SoccerEnv): FieldGeom {
  return { W: env.W, H: env.H, pps: env.pps, goalYMin: env.goalYMin, goalYMax: env.goalYMax, goalDepth: env.goalDepth };
}

export function captureFrame(env: SoccerEnv): Frame {
  return {
    t: env.tick,
    players: env.players.map((p) => ({ x: p.x, y: p.y, h: p.heading, v: p.speed })),
    ball: { x: env.ball.x, y: env.ball.y, vx: env.ball.vx, vy: env.ball.vy },
    score: [env.scores[0], env.scores[1]],
  };
}

/** Frame representing the state before the most recent step (for interpolation). */
export function capturePrevFrame(env: SoccerEnv, cur: Frame): Frame {
  return {
    ...cur,
    players: cur.players.map((p, i) => ({ ...p, x: env.prevPlayers[i].x, y: env.prevPlayers[i].y, h: env.prevPlayers[i].heading })),
    ball: { ...cur.ball, x: env.prevBall.x, y: env.prevBall.y },
  };
}

export function lerpAngle(a: number, b: number, t: number) {
  let d = b - a;
  while (d > Math.PI) d -= 2 * Math.PI;
  while (d < -Math.PI) d += 2 * Math.PI;
  return a + d * t;
}
