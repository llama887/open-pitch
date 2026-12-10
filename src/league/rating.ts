// Bradley-Terry ratings on the Elo scale.
//
// Ratings are the maximum-likelihood strengths of a Bradley-Terry model fitted
// with Hunter's MM algorithm, with draws counted as half a win. A weak prior
// (a few virtual draws against a fixed reference) keeps a winless or
// unbeaten entry finite. Strengths are reported as 400*log10(p) and shifted so
// the anchor entry sits at a fixed value. Unlike sequential Elo, the result
// does not depend on match order, so re-running the season gives the same table.

import { makeRng } from "../sim/dmath";

export interface Game {
  a: number;
  b: number;
  /** Score for `a`: 1 win, 0.5 draw, 0 loss. */
  s: number;
}

export function fitBradleyTerry(n: number, games: Game[], prior = 2, iters = 2000): number[] {
  const p = new Array(n).fill(1);
  const W = new Array(n).fill(0.5 * prior);
  const pairs = new Map<number, number>();
  for (const g of games) {
    W[g.a] += g.s;
    W[g.b] += 1 - g.s;
    const key = g.a < g.b ? g.a * n + g.b : g.b * n + g.a;
    pairs.set(key, (pairs.get(key) ?? 0) + 1);
  }
  const list = [...pairs.entries()].map(([k, c]) => [Math.floor(k / n), k % n, c] as const);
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
  return p.map((x) => (400 * Math.log(x)) / Math.LN10);
}

/**
 * Centre the scale so a fixed reference set of entries averages `value`.
 * Centring on several entries, rather than pinning one, keeps any single
 * entry's uncertainty from leaking into every other rating.
 */
export function centre(raw: number[], ref: number[], value = 1500): number[] {
  const m = ref.reduce((t, i) => t + raw[i], 0) / ref.length;
  return raw.map((r) => r - m + value);
}

/**
 * Robust rank: 1 + the number of entries that are clearly ahead, where "clearly"
 * means the 95% bootstrap interval of the rating gap excludes zero. Entries that
 * cannot be separated share a rank.
 */
export function robustRanks(refits: number[][], members: number[]): Map<number, number> {
  const out = new Map<number, number>();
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

/**
 * Cluster bootstrap. Games that share a seed (the two side-swapped games of a
 * pairing) are resampled together, because they are not independent. Returns
 * one anchored rating vector per resample, so callers can take intervals for
 * single ratings and for differences between ratings from the same refits.
 */
export function bootstrapRefits(n: number, clusters: Game[][], scale: (raw: number[]) => number[], samples = 200, seed = 7): number[][] {
  const rng = makeRng(seed);
  const out: number[][] = [];
  for (let s = 0; s < samples; s++) {
    const res: Game[] = [];
    for (let k = 0; k < clusters.length; k++) res.push(...clusters[Math.floor(rng() * clusters.length)]);
    out.push(scale(fitBradleyTerry(n, res, 2, 400)));
  }
  return out;
}

/**
 * Paired cluster bootstrap for an ablation: two datasets played on the same
 * schedule and seeds (cluster k in A is the same pairing and seed as cluster k
 * in B). Each resample draws the same cluster indices for both, so the returned
 * per-entry differences (A minus B) cancel the shared seed luck.
 */
export function pairedBootstrapDiff(
  n: number,
  a: Game[][],
  b: Game[][],
  scale: (raw: number[]) => number[],
  samples = 300,
  seed = 11,
): number[][] {
  const rng = makeRng(seed);
  const out: number[][] = [];
  for (let s = 0; s < samples; s++) {
    const ra: Game[] = [];
    const rb: Game[] = [];
    for (let k = 0; k < a.length; k++) {
      const j = Math.floor(rng() * a.length);
      ra.push(...a[j]);
      rb.push(...b[j]);
    }
    const ea = scale(fitBradleyTerry(n, ra, 2, 400));
    const eb = scale(fitBradleyTerry(n, rb, 2, 400));
    out.push(ea.map((x, i) => x - eb[i]));
  }
  return out;
}

/** 95% percentile interval of a statistic across refits. */
export function percentile95(values: number[]): [number, number] {
  const d = values.slice().sort((x, y) => x - y);
  return [d[Math.floor(0.025 * (d.length - 1))], d[Math.ceil(0.975 * (d.length - 1))]];
}

/** Expected score of A against B under the Elo/BT model. */
export function expectedScore(ra: number, rb: number) {
  return 1 / (1 + Math.pow(10, (rb - ra) / 400));
}
