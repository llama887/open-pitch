// Imports the quadruped track's data from the Isaac Sim / Isaac Lab Go2 project
// (github.com/Chester-031/go2-kick-progress-report, 2v2 branch):
//
//   1. Recordings written by scripts/record_team.py (.npz) become compact replay
//      files: public/isaac/<recording>/<episode>.bin (gzipped int16) plus src/data/isaac.json.
//      Events are recomputed with the repo's own definitions (team_env.py):
//      floor contact from link heights and tilt, ball touches from link-origin
//      distance, robot contact and falls from the force arrays when recorded.
//   2. Match results written by scripts/eval_team.py (checkpoint A vs B JSON)
//      become the quadruped 2v2 ladder: Bradley-Terry ratings with bootstrap
//      intervals. With no eval files, the ladder is published as "pending".
//
// Usage: npm run isaac            (reads isaac.config.json)

import { gzipSync } from "node:zlib";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Npz } from "./npz";
import { fitBradleyTerry, percentile95 } from "../../src/league/rating";
import { makeRng } from "../../src/sim/dmath";
import type { IsaacData, IsaacEpisode, IsaacLadder, IsaacRecording, IsaacRobotStats, IsaacStanding } from "../../src/league/isaacTypes";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const TICK_S = 0.02; // 50 Hz env ticks (team_env.py: 200 Hz physics, decimation 4)
const STRIDE = 2; // store every 2nd tick: 25 Hz replays
// team_env.py constants
const TOUCH_DISTANCE_M = 0.21;
const FLOOR_TILT_UP_Z = 0.5;
const FLOOR_LINK_HEIGHT_M: [string, number][] = [
  ["base", 0.12], ["_calf", 0.03], ["_hip", 0.06], ["_thigh", 0.06], ["Head_upper", 0.06], ["Head_lower", 0.04],
];
const BASE_CONTACT_FALL_N = 1.0; // task_limits.py: base force above 1 N counts a fall

interface RecordingConfig {
  file: string;
  id: string;
  label: string;
  control?: "position" | "velocity";
  iteration?: number;
  starts: "adr" | "field";
  defenders?: "policy" | "parked" | "blind";
  note?: string;
  pick?: { goals: number; draws: number };
}
interface Config {
  recordingsRoot?: string;
  recordings: RecordingConfig[];
  evals?: { dir: string; conditions?: string[]; names?: Record<string, string> };
}

const config = JSON.parse(readFileSync(join(ROOT, "isaac.config.json"), "utf8")) as Config;
const root = process.env.ISAAC_RECORDINGS ?? config.recordingsRoot ?? ".";
const outDir = join(ROOT, "public", "isaac");
rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });

function floorThreshold(name: string): number | null {
  if (name.endsWith("_foot")) return null;
  for (const [frag, h] of FLOOR_LINK_HEIGHT_M) if (name.includes(frag)) return h;
  return null;
}

function intervals(on: boolean[]): [number, number][] {
  const out: [number, number][] = [];
  let start = -1;
  on.forEach((v, t) => {
    if (v && start < 0) start = t;
    if (!v && start >= 0) { out.push([start, t]); start = -1; }
  });
  if (start >= 0) out.push([start, on.length]);
  return out;
}
const sec = (t: number) => +(t * TICK_S).toFixed(2);

function importRecording(rc: RecordingConfig): IsaacRecording | null {
  const path = resolve(root, rc.file);
  if (!existsSync(path)) {
    console.warn(`skip ${rc.id}: ${path} not found`);
    return null;
  }
  const npz = new Npz(path);
  const index = npz.json("index_json") as {
    body_names: string[];
    teams: number[];
    episodes: { key: string; outcome: string; seconds: number; red_goal_side: number; attacking_team?: number; caption: string[]; difficulty?: number }[];
  };
  const names = index.body_names;
  const L = names.length;
  const baseIdx = names.indexOf("base");
  const thresholds = names.map(floorThreshold);
  const tally: Record<string, number> = {};
  for (const ep of index.episodes) tally[ep.outcome] = (tally[ep.outcome] ?? 0) + 1;

  // Pick episodes: goals of watchable length first, then draws.
  const pick = rc.pick ?? { goals: 4, draws: 1 };
  const goals = index.episodes
    .filter((e) => e.outcome.endsWith("scores"))
    .sort((a, b) => Math.abs(a.seconds - 5) - Math.abs(b.seconds - 5))
    .slice(0, pick.goals);
  const draws = index.episodes.filter((e) => e.outcome.startsWith("draw")).slice(0, pick.draws);
  const chosen = [...goals, ...draws];

  const episodes: IsaacEpisode[] = [];
  mkdirSync(join(outDir, rc.id), { recursive: true });
  for (const ep of chosen) {
    const bodies = npz.array(`${ep.key}_bodies`); // [T,4,L,3]
    const quats = npz.array(`${ep.key}_body_quats`); // [T,4,L,4] w x y z
    const ball = npz.array(`${ep.key}_ball`); // [T,3]
    const ballQ = npz.array(`${ep.key}_ball_quat`); // [T,4]
    const forces = npz.has(`${ep.key}_link_forces`) ? npz.array(`${ep.key}_link_forces`) : null; // [T,4,L,3]
    const contact = npz.has(`${ep.key}_robot_contact`) ? npz.array(`${ep.key}_robot_contact`) : null; // [T,4,4]
    const T = bodies.shape[0];
    const B = bodies.data as Float32Array;
    const Q = quats.data as Float32Array;
    const BL = ball.data as Float32Array;
    const BQ = ballQ.data as Float32Array;
    const pos = (t: number, r: number, l: number, k: number) => B[((t * 4 + r) * L + l) * 3 + k];

    // Per-tick events, exactly as team_env.py defines them.
    const floor: boolean[][] = [[], [], [], []];
    const near: boolean[][] = [[], [], [], []];
    const fallOn: boolean[][] = [[], [], [], []];
    const pairOn = new Map<string, boolean[]>();
    for (let t = 0; t < T; t++) {
      for (let r = 0; r < 4; r++) {
        let low = false;
        let closest = Infinity;
        for (let l = 0; l < L; l++) {
          const th = thresholds[l];
          if (th !== null && pos(t, r, l, 2) < th) low = true;
          const dx = pos(t, r, l, 0) - BL[t * 3], dy = pos(t, r, l, 1) - BL[t * 3 + 1], dz = pos(t, r, l, 2) - BL[t * 3 + 2];
          closest = Math.min(closest, Math.sqrt(dx * dx + dy * dy + dz * dz));
        }
        const q = ((t * 4 + r) * L + baseIdx) * 4;
        const qx = Q[q + 1], qy = Q[q + 2];
        const upZ = 1 - 2 * (qx * qx + qy * qy); // body z axis, world z component
        floor[r].push(low || upZ < FLOOR_TILT_UP_Z);
        near[r].push(closest <= TOUCH_DISTANCE_M);
        if (forces) {
          const F = forces.data as Float32Array;
          const f = ((t * 4 + r) * L + baseIdx) * 3;
          fallOn[r].push(Math.hypot(F[f], F[f + 1], F[f + 2]) > BASE_CONTACT_FALL_N);
        }
      }
      if (contact) {
        const C = contact.data as Float32Array;
        for (let a = 0; a < 4; a++) for (let b = a + 1; b < 4; b++) {
          const key = `${a}-${b}`;
          if (!pairOn.has(key)) pairOn.set(key, []);
          pairOn.get(key)!.push(C[(t * 4 + a) * 4 + b] > 0 || C[(t * 4 + b) * 4 + a] > 0);
        }
      }
    }

    const floorIv = floor.map(intervals);
    const touchT = near.map((on) => intervals(on).map(([s]) => s));
    const fallT = forces ? fallOn.map((on) => intervals(on).map(([s]) => s)) : null;
    const contacts = contact
      ? [...pairOn.entries()].flatMap(([key, on]) => {
          const [a, b] = key.split("-").map(Number);
          return intervals(on).map(([s, e]) => ({ a, b, opponents: index.teams[a] !== index.teams[b], start: sec(s), end: sec(e) }));
        })
      : null;
    const stats: IsaacRobotStats[] = [0, 1, 2, 3].map((r) => ({
      floorTouchdowns: floorIv[r].length,
      floorSeconds: sec(floorIv[r].reduce((t, [s, e]) => t + e - s, 0)),
      ballTouches: touchT[r].length,
      falls: fallT ? fallT[r].length : null,
      opponentContactSeconds: contacts
        ? +contacts.filter((c) => c.opponents && (c.a === r || c.b === r)).reduce((t, c) => t + c.end - c.start, 0).toFixed(2)
        : null,
    }));

    // Compact replay: int16 per value. Links in mm, base orientation as unit quaternion * 32767, ball likewise.
    const frames = Math.ceil(T / STRIDE);
    const PER = 4 * (L * 3 + 4) + 7;
    const out = new Int16Array(frames * PER);
    let k = 0;
    const mm = (v: number) => Math.max(-32767, Math.min(32767, Math.round(v * 1000)));
    const qn = (v: number) => Math.round(Math.max(-1, Math.min(1, v)) * 32767);
    for (let t = 0; t < T; t += STRIDE) {
      for (let r = 0; r < 4; r++) {
        for (let l = 0; l < L; l++) for (let c = 0; c < 3; c++) out[k++] = mm(pos(t, r, l, c));
        const q = ((t * 4 + r) * L + baseIdx) * 4;
        for (let c = 0; c < 4; c++) out[k++] = qn(Q[q + c]);
      }
      for (let c = 0; c < 3; c++) out[k++] = mm(BL[t * 3 + c]);
      for (let c = 0; c < 4; c++) out[k++] = qn(BQ[t * 4 + c]);
    }
    // .bin, not .gz: some static hosts add Content-Encoding: gzip for .gz, others don't. The client sniffs the gzip magic bytes.
    const file = `${ep.key}.bin`;
    writeFileSync(join(outDir, rc.id, file), gzipSync(Buffer.from(out.buffer), { level: 9 }));

    const attack = /^(red|blue) attacks/.exec(ep.caption[1] ?? "")?.[1] ?? null;
    episodes.push({
      key: ep.key,
      file: `isaac/${rc.id}/${file}`,
      outcome: ep.outcome,
      winner: ep.outcome === "red scores" ? "red" : ep.outcome === "blue scores" ? "blue" : null,
      seconds: +ep.seconds.toFixed(2),
      frames,
      stride: STRIDE,
      redGoalSide: ep.red_goal_side,
      attacking: attack as "red" | "blue" | null,
      start: (ep.caption[1] ?? "").replace(/^(red|blue) attacks: /, "").replace(/, others >= nan m$/, ""),
      stats,
      events: {
        goal: ep.outcome.endsWith("scores") ? { t: sec(T), team: ep.outcome.startsWith("red") ? "red" : "blue" } : null,
        floor: floorIv.map((iv) => iv.map(([s, e]) => [sec(s), sec(e)] as [number, number])),
        touches: touchT.map((ts) => ts.map(sec)),
        falls: fallT ? fallT.map((ts) => ts.map(sec)) : null,
        contacts,
      },
    });
  }
  npz.close();
  const forcesRecorded = episodes.some((e) => e.events.contacts !== null);
  console.log(`${rc.id.padEnd(30)} ${index.episodes.length} episodes, kept ${episodes.length}${forcesRecorded ? " (with contact forces)" : ""}`);
  return {
    id: rc.id,
    label: rc.label,
    source: basename(rc.file),
    control: rc.control ?? null,
    iteration: rc.iteration ?? null,
    starts: rc.starts,
    defenders: rc.defenders ?? "policy",
    note: rc.note ?? null,
    selfPlay: true,
    bodyNames: names,
    teams: index.teams,
    episodeCount: index.episodes.length,
    outcomes: tally,
    forcesRecorded,
    episodes,
  };
}

// ---------- eval_team.py results -> ladder ----------
function importEvals(): IsaacLadder | null {
  const ev = config.evals;
  if (!ev) return null;
  const dir = resolve(ROOT, ev.dir);
  if (!existsSync(dir)) return null;
  const files = readdirSync(dir).filter((f) => f.endsWith(".json"));
  if (!files.length) return null;
  type Res = { red: string; blue: string; results: Record<string, Record<string, { episodes: number; win: number; draw: number; loss: number; falls: number; floor_share: number }>> };
  const nameOf = (p: string) => ev.names?.[p] ?? ev.names?.[basename(p)] ?? basename(p).replace(/\.pt$/, "");
  const players = new Map<string, number>();
  const games: { a: number; b: number; s: number }[] = [];
  const perPlayer = new Map<number, { w: number; d: number; l: number; falls: number; floor: number; n: number }>();
  const pair = new Map<string, { s: number; n: number }>();
  for (const f of files) {
    const r = JSON.parse(readFileSync(join(dir, f), "utf8")) as Res;
    const red = nameOf(r.red), blue = nameOf(r.blue);
    if (red === blue) continue;
    for (const p of [red, blue]) if (!players.has(p)) players.set(p, players.size);
    const a = players.get(red)!, b = players.get(blue)!;
    for (const [cond, byLabel] of Object.entries(r.results)) {
      if (cond.startsWith("solo") || (ev.conditions && !ev.conditions.includes(cond))) continue;
      const all = byLabel.all;
      if (!all) continue;
      const w = Math.round(all.win * all.episodes), l = Math.round(all.loss * all.episodes), d = all.episodes - w - l;
      for (let i = 0; i < w; i++) games.push({ a, b, s: 1 });
      for (let i = 0; i < d; i++) games.push({ a, b, s: 0.5 });
      for (let i = 0; i < l; i++) games.push({ a, b, s: 0 });
      for (const [idx, ww, ll] of [[a, w, l], [b, l, w]] as const) {
        const s = perPlayer.get(idx) ?? { w: 0, d: 0, l: 0, falls: 0, floor: 0, n: 0 };
        s.w += ww; s.l += ll; s.d += d; s.n += all.episodes;
        if (idx === a) { s.falls += all.falls * all.episodes; s.floor += all.floor_share * all.episodes; }
        perPlayer.set(idx, s);
      }
      for (const [x, y, sc] of [[red, blue, (w + d / 2) / all.episodes], [blue, red, (l + d / 2) / all.episodes]] as const) {
        const key = `${x}|${y}`;
        const pv = pair.get(key) ?? { s: 0, n: 0 };
        pv.s += sc * all.episodes; pv.n += all.episodes;
        pair.set(key, pv);
      }
    }
  }
  const n = players.size;
  if (n < 2 || !games.length) return null;
  const all = [...players.keys()];
  const scale = (raw: number[]) => { const m = raw.reduce((t, x) => t + x, 0) / raw.length; return raw.map((x) => x - m + 1500); };
  const elo = scale(fitBradleyTerry(n, games));
  const rng = makeRng(17);
  const refits: number[][] = [];
  for (let s = 0; s < 300; s++) {
    const res = games.map(() => games[Math.floor(rng() * games.length)]);
    refits.push(scale(fitBradleyTerry(n, res, 2, 400)));
  }
  const standings: IsaacStanding[] = all.map((name, i) => {
    const [lo, hi] = percentile95(refits.map((r) => r[i]));
    let ahead = 0, behind = 0;
    for (let j = 0; j < n; j++) {
      if (j === i) continue;
      const [dlo, dhi] = percentile95(refits.map((r) => r[j] - r[i]));
      if (dlo > 0) ahead++;
      if (dhi < 0) behind++;
    }
    const p = perPlayer.get(i)!;
    return { name, elo: Math.round(elo[i]), lo: Math.round(lo), hi: Math.round(hi), rankLo: ahead + 1, rankHi: n - behind, episodes: p.n, w: p.w, d: p.d, l: p.l };
  }).sort((x, y) => y.elo - x.elo);
  const h2h: IsaacLadder["h2h"] = {};
  for (const [key, v] of pair) {
    const [x, y] = key.split("|");
    (h2h[x] ??= {})[y] = { score: +(v.s / v.n).toFixed(3), episodes: v.n };
  }
  return { files: files.length, episodes: games.length, conditions: ev.conditions ?? null, standings, h2h };
}

const recordings = config.recordings.map(importRecording).filter((r): r is IsaacRecording => r !== null);
const ladder = importEvals();
const data: IsaacData = {
  generatedAt: new Date().toISOString(),
  repo: "https://github.com/Chester-031/go2-kick-progress-report",
  field: { length: 8, width: 5, goalWidth: 1.2, goalDepth: 0.6, wallHeight: 0.35, wallThickness: 0.1, ballRadius: 0.11, goalLineX: 4.0 },
  recordings,
  ladder,
};
writeFileSync(join(ROOT, "src", "data", "isaac.json"), JSON.stringify(data, null, 1));
console.log(`wrote src/data/isaac.json: ${recordings.length} recordings, ladder ${ladder ? `${ladder.standings.length} checkpoints from ${ladder.files} eval files` : "pending (no eval_team.py results)"}`);
