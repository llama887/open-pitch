// Runs the PufferFootball 11v11 house-bot season, fits ratings, and
// writes the data the site reads:
//   src/data/league.json            standings, history, head-to-head, recent matches
//   public/data/<board>.json        every match (for the replay viewer)
//
// Usage: npm run league      (deterministic; same output for the same code)
//
// The same script ships bundled as /source/build-league.mjs. Run standalone:
//   node build-league.mjs --out ./open-pitch-data
// and it writes league.json plus one match file per board into that folder, with
// the same sourceHash and standings as the published site.

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { BOTS } from "../src/sim/bots";
import { hashSeed } from "../src/sim/dmath";
import type { Mode, Track } from "../src/sim/env";
import { runMatch } from "../src/sim/match";
import { bootstrapRefits, centre, expectedScore, fitBradleyTerry, percentile95, robustRanks, type Game } from "../src/league/rating";
import type { BoardId, BoardSummary, FormResult, LeagueData, MatchRow, Standing } from "../src/league/types";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const outFlag = process.argv.indexOf("--out");
const OUT = outFlag > 0 ? process.argv[outFlag + 1] : null;
const ROUNDS = 10;
/** Per pairing per round: 4 seeds, each played from both sides (common random numbers). */
const GAMES_PER_PAIR_PER_ROUND = 8;

/** Hash of the code that determines every result and rating, so a published table names its exact source. */
declare const __SOURCE_HASH__: string | undefined;
function sourceHash(): string {
  if (typeof __SOURCE_HASH__ !== "undefined") return __SOURCE_HASH__;
  const files = ["src/sim/dmath.ts", "src/sim/env.ts", "src/sim/bots.ts", "src/sim/match.ts", "src/league/rating.ts", "scripts/build-league.ts"];
  const h = createHash("sha256");
  for (const f of files) h.update(readFileSync(join(ROOT, f), "utf8").replace(/\r/g, ""));
  return h.digest("hex").slice(0, 12);
}
const PROVISIONAL_GAMES = 30;
/** The scale is centred so these entries average 1500: every house bot present from round 1 except Random. */
const REFERENCE = BOTS.filter((b) => b.since === 1 && b.id !== "random").map((b) => b.id);

const TRACKS: Track[] = ["pufferfootball"];
const MODES: Mode[] = ["11v11"];

function runBoard(track: Track, mode: Mode): { summary: BoardSummary; matches: MatchRow[] } {
  const board = `${track}-${mode}` as BoardId;
  const short = `pf${mode.split("v")[0]}`;
  const ids = BOTS.map((b) => b.id);
  const idx = new Map(ids.map((id, i) => [id, i]));
  const matches: MatchRow[] = [];
  let k = 0;
  for (let r = 1; r <= ROUNDS; r++) {
    const active = BOTS.filter((b) => b.since <= r).map((b) => b.id);
    const pairs: [string, string][] = [];
    for (let i = 0; i < active.length; i++) for (let j = i + 1; j < active.length; j++) pairs.push([active[i], active[j]]);
    // Deterministic shuffle of the round's schedule (seeds depend only on the pairing, not the order).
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
            g: res.events.filter((e) => e.type === "goal").map((e) => [e.t, e.slot]),
          });
        }
      }
    }
  }

  const toGame = (m: MatchRow): Game => ({
    a: idx.get(m.a)!,
    b: idx.get(m.b)!,
    s: m.s[0] > m.s[1] ? 1 : m.s[0] < m.s[1] ? 0 : 0.5,
  });
  const n = ids.length;
  const ref = REFERENCE.map((id) => idx.get(id)!);
  const scale = (raw: number[]) => centre(raw, ref, 1500);

  // Rating after each round, refit on cumulative matches, on the same centred scale.
  const history: (number | null)[][] = ids.map(() => []);
  for (let r = 1; r <= ROUNDS; r++) {
    const elo = scale(fitBradleyTerry(n, matches.filter((m) => m.r <= r).map(toGame)));
    ids.forEach((_, i) => history[i].push(BOTS[i].since <= r ? Math.round(elo[i]) : null));
  }

  // Resample the two side-swapped games of each pairing together.
  const clustersUpTo = (round: number) => {
    const map = new Map<string, Game[]>();
    for (const m of matches) {
      if (m.r > round) continue;
      const key = `${m.r}|${m.seed}|${[m.a, m.b].sort().join("/")}`;
      if (!map.has(key)) map.set(key, []);
      map.get(key)!.push(toGame(m));
    }
    return [...map.values()];
  };
  const elo = scale(fitBradleyTerry(n, matches.map(toGame)));
  const refits = bootstrapRefits(n, clustersUpTo(ROUNDS), scale, 300, hashSeed(board, "ci"));
  const ci = ids.map((_, i) => percentile95(refits.map((r) => r[i])));
  const members = (round: number) => ids.map((_, i) => i).filter((i) => BOTS[i].since <= round);
  const rankNow = robustRanks(refits, members(ROUNDS));
  // Rank range: best case counts teams clearly ahead, worst case counts teams clearly behind.
  const rankRange = new Map<number, [number, number]>();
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

  const standings: Standing[] = BOTS.map((bot, i) => {
    let w = 0, d = 0, l = 0, gf = 0, ga = 0;
    const form: FormResult[] = [];
    let games = 0;
    for (const m of matches) {
      if (m.a !== bot.id && m.b !== bot.id) continue;
      const slot: 0 | 1 = m.a === bot.id ? 0 : 1;
      games++;
      const mine = m.s[slot];
      const theirs = m.s[1 - slot];
      gf += mine;
      ga += theirs;
      const res: FormResult = mine > theirs ? "W" : mine < theirs ? "L" : "D";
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
      rank: rankNow.get(i)!,
      rankLo: rankRange.get(i)?.[0] ?? rankNow.get(i)!,
      rankHi: rankRange.get(i)?.[1] ?? rankNow.get(i)!,
      prevRank: rankPrev.get(i) ?? null,
      elo: Math.round(elo[i]),
      lo: Math.round(ci[i][0]),
      hi: Math.round(ci[i][1]),
      games,
      w, d, l, gf, ga,
      form: form.slice(-5),
      history: history[i],
      provisional: games < PROVISIONAL_GAMES,
      gapNext: null,
    };
  }).sort((x, y) => y.elo - x.elo);
  for (let k = 0; k < standings.length - 1; k++) {
    const i = idx.get(standings[k].id)!;
    const j = idx.get(standings[k + 1].id)!;
    const diffs = refits.map((r) => r[i] - r[j]);
    const [lo, hi] = percentile95(diffs);
    standings[k].gapNext = { lo: Math.round(lo), hi: Math.round(hi), p: +(diffs.filter((d) => d > 0).length / diffs.length).toFixed(3) };
  }

  const h2h: BoardSummary["h2h"] = {};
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
      const er = elo[idx.get(row)!];
      const ec = elo[idx.get(col)!];
      h2h[row][col] = { score: g ? +(s / g).toFixed(3) : 0, games: g, expected: +expectedScore(er, ec).toFixed(3) };
    }
  }

  const goals = matches.reduce((t, m) => t + m.s[0] + m.s[1], 0);
  const draws = matches.filter((m) => m.s[0] === m.s[1]).length;
  const timeouts = matches.filter((m) => m.steps >= 3000).length;
  const summary: BoardSummary = {
    id: board,
    track,
    mode,
    rounds: ROUNDS,
    matches: matches.length,
    goalsPerMatch: +(goals / matches.length).toFixed(2),
    drawRate: +(draws / matches.length).toFixed(3),
    timeoutRate: +(timeouts / matches.length).toFixed(3),
    avgSeconds: +((matches.reduce((t, m) => t + m.steps, 0) / matches.length) * 0.05).toFixed(1),
    standings,
    h2h,
    // One match per pairing from the latest round (the first side of each seed), in schedule order.
    recent: (() => {
      const seen = new Set<string>();
      const out: MatchRow[] = [];
      for (const m of matches.filter((x) => x.r === ROUNDS).reverse()) {
        const key = [m.a, m.b].sort().join("/");
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(m);
      }
      return out.slice(0, 12);
    })(),
  };
  return { summary, matches };
}

const t0 = performance.now();
const boards = {} as Record<BoardId, BoardSummary>;
const dataDir = OUT ?? join(ROOT, "src/data");
const matchDir = OUT ?? join(ROOT, "public/data");
mkdirSync(dataDir, { recursive: true });
mkdirSync(matchDir, { recursive: true });
void existsSync;
for (const track of TRACKS) {
  for (const mode of MODES) {
    const { summary, matches } = runBoard(track, mode);
    boards[summary.id] = summary;
    writeFileSync(join(matchDir, `${summary.id}.json`), JSON.stringify(matches));
    const top = summary.standings.slice(0, 4).map((s) => `#${s.rank} ${s.name} ${s.elo} [${s.lo},${s.hi}]`).join(", ");
    console.log(`${summary.id.padEnd(20)} ${summary.matches} matches  top: ${top}`);
  }
}

const data: LeagueData = {
  generatedAt: new Date().toISOString(),
  sourceHash: sourceHash(),
  gamesPerPairPerRound: GAMES_PER_PAIR_PER_ROUND,
  season: "Preview season",
  rounds: ROUNDS,
  boards,
};
writeFileSync(join(dataDir, "league.json"), JSON.stringify(data, null, 1));
console.log(`sourceHash ${data.sourceHash}`);
console.log(`done in ${((performance.now() - t0) / 1000).toFixed(1)}s`);
