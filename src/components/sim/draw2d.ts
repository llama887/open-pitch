import { BALL_RADIUS, PLAYER_RADIUS } from "../../sim/env";
import { lerpAngle, type FieldGeom, type Frame } from "../../sim/frame";

export const TEAM = {
  red: { fill: "#e5484d", dark: "#8f1d22", text: "#fff" },
  cyan: { fill: "#22c7c9", dark: "#0b6466", text: "#032325" },
};

export interface DrawOpts {
  /** Highlight a player (slot 0 index) as human-controlled. */
  human?: number | null;
  trail?: { x: number; y: number }[];
  showNumbers?: boolean;
}

/** World-space margins around the field so the goals are visible. */
export function margins(g: FieldGeom) {
  return { x: g.goalDepth + 10, top: 12, bottom: 12 };
}

export function worldSize(g: FieldGeom) {
  const m = margins(g);
  return { w: g.W + 2 * m.x, h: g.H + m.top + m.bottom };
}

export function drawPitch(ctx: CanvasRenderingContext2D, g: FieldGeom, prev: Frame, cur: Frame, alpha: number, cssW: number, cssH: number, opts: DrawOpts = {}) {
  const m = margins(g);
  const ws = worldSize(g);
  const s = Math.min(cssW / ws.w, cssH / ws.h);
  const ox = (cssW - ws.w * s) / 2 + m.x * s;
  const oy = (cssH - ws.h * s) / 2 + m.top * s;
  ctx.save();
  ctx.clearRect(0, 0, cssW, cssH);
  ctx.translate(ox, oy);
  ctx.scale(s, s);

  // Turf with mowing stripes.
  const stripes = 12;
  for (let i = 0; i < stripes; i++) {
    ctx.fillStyle = i % 2 === 0 ? "#0b3a33" : "#0d4239";
    ctx.fillRect((g.W / stripes) * i, 0, g.W / stripes + 0.5, g.H);
  }
  const lw = 2 / s > 1.6 ? 1.6 : 2 / s;
  ctx.lineWidth = Math.max(1.2, lw);
  ctx.strokeStyle = "rgba(255,255,255,0.55)";
  ctx.strokeRect(0, 0, g.W, g.H);
  ctx.beginPath();
  ctx.moveTo(g.W / 2, 0);
  ctx.lineTo(g.W / 2, g.H);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(g.W / 2, g.H / 2, g.H * 0.16, 0, Math.PI * 2);
  ctx.stroke();
  ctx.fillStyle = "rgba(255,255,255,0.6)";
  ctx.beginPath();
  ctx.arc(g.W / 2, g.H / 2, 2.2, 0, Math.PI * 2);
  ctx.fill();
  // Penalty areas (cosmetic).
  const boxD = g.W * 0.12;
  const boxY0 = g.goalYMin - g.H * 0.12;
  const boxY1 = g.goalYMax + g.H * 0.12;
  ctx.strokeRect(0, boxY0, boxD, boxY1 - boxY0);
  ctx.strokeRect(g.W - boxD, boxY0, boxD, boxY1 - boxY0);

  // Goals: net behind each goal line.
  for (const side of [0, 1]) {
    const x0 = side === 0 ? -g.goalDepth : g.W;
    ctx.fillStyle = side === 0 ? "rgba(229,72,77,0.16)" : "rgba(34,199,201,0.16)";
    ctx.fillRect(x0, g.goalYMin, g.goalDepth, g.goalYMax - g.goalYMin);
    ctx.save();
    ctx.beginPath();
    ctx.rect(x0, g.goalYMin, g.goalDepth, g.goalYMax - g.goalYMin);
    ctx.clip();
    ctx.strokeStyle = "rgba(255,255,255,0.18)";
    ctx.lineWidth = 0.8;
    for (let k = -g.goalDepth * 2; k < g.goalYMax - g.goalYMin + g.goalDepth; k += 6) {
      ctx.beginPath();
      ctx.moveTo(x0, g.goalYMin + k);
      ctx.lineTo(x0 + g.goalDepth, g.goalYMin + k + g.goalDepth);
      ctx.stroke();
    }
    ctx.restore();
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    const gx = side === 0 ? 0 : g.W;
    const bx = side === 0 ? -g.goalDepth : g.W + g.goalDepth;
    ctx.moveTo(gx, g.goalYMin);
    ctx.lineTo(bx, g.goalYMin);
    ctx.lineTo(bx, g.goalYMax);
    ctx.lineTo(gx, g.goalYMax);
    ctx.stroke();
  }

  // Ball trail.
  if (opts.trail && opts.trail.length > 1) {
    for (let i = 1; i < opts.trail.length; i++) {
      const a = i / opts.trail.length;
      ctx.strokeStyle = `rgba(255,255,255,${0.22 * a})`;
      ctx.lineWidth = BALL_RADIUS * 1.2 * a;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(opts.trail[i - 1].x, opts.trail[i - 1].y);
      ctx.lineTo(opts.trail[i].x, opts.trail[i].y);
      ctx.stroke();
    }
  }

  // Players.
  const n = cur.players.length;
  const pps = n / 2;
  for (let i = 0; i < n; i++) {
    const p = cur.players[i];
    const q = prev.players[i] ?? p;
    const x = q.x + (p.x - q.x) * alpha;
    const y = q.y + (p.y - q.y) * alpha;
    const h = lerpAngle(q.h, p.h, alpha);
    const team = i < pps ? TEAM.red : TEAM.cyan;
    const benched = false;
    const fallen = false;
    ctx.globalAlpha = benched ? 0.45 : 1;
    // shadow
    ctx.fillStyle = "rgba(0,0,0,0.28)";
    ctx.beginPath();
    ctx.ellipse(x + 2.5, y + 3.5, PLAYER_RADIUS, PLAYER_RADIUS * 0.92, 0, 0, Math.PI * 2);
    ctx.fill();
    // body
    ctx.fillStyle = team.fill;
    ctx.beginPath();
    ctx.arc(x, y, PLAYER_RADIUS, 0, Math.PI * 2);
    ctx.fill();
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = team.dark;
    ctx.stroke();
    // heading nose
    if (!fallen) {
      ctx.fillStyle = "#ffffff";
      ctx.beginPath();
      const c = Math.cos(h), sn = Math.sin(h);
      ctx.moveTo(x + c * (PLAYER_RADIUS + 5), y + sn * (PLAYER_RADIUS + 5));
      ctx.lineTo(x + c * (PLAYER_RADIUS - 6) - sn * 6, y + sn * (PLAYER_RADIUS - 6) + c * 6);
      ctx.lineTo(x + c * (PLAYER_RADIUS - 6) + sn * 6, y + sn * (PLAYER_RADIUS - 6) - c * 6);
      ctx.closePath();
      ctx.fill();
    } else {
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(x - 7, y - 7);
      ctx.lineTo(x + 7, y + 7);
      ctx.moveTo(x + 7, y - 7);
      ctx.lineTo(x - 7, y + 7);
      ctx.stroke();
    }
    if (opts.showNumbers !== false && !fallen) {
      ctx.fillStyle = team.text;
      ctx.font = `700 ${15}px "Barlow Condensed", sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(String((i % pps) + 1), x - Math.cos(h) * 2, y - Math.sin(h) * 2 + 1);
    }
    if (opts.human === i) {
      ctx.globalAlpha = 1;
      ctx.strokeStyle = "#ffd23f";
      ctx.lineWidth = 2.5;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      ctx.arc(x, y, PLAYER_RADIUS + 7, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.globalAlpha = 1;
  }

  // Ball.
  const bx = prev.ball.x + (cur.ball.x - prev.ball.x) * alpha;
  const by = prev.ball.y + (cur.ball.y - prev.ball.y) * alpha;
  ctx.fillStyle = "rgba(0,0,0,0.35)";
  ctx.beginPath();
  ctx.ellipse(bx + 2, by + 3, BALL_RADIUS, BALL_RADIUS * 0.85, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#ffffff";
  ctx.beginPath();
  ctx.arc(bx, by, BALL_RADIUS, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#0b1d1d";
  ctx.beginPath();
  ctx.arc(bx, by, BALL_RADIUS * 0.38, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}
