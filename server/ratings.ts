import { fitBradleyTerry, percentile95, type Game } from "../src/league/rating";
import { grfClips } from "./grfReplays";
import { makeRng } from "../src/sim/dmath";
import { getMatchesByTrack, getPolicies, getRatedMatchesByTrack } from "./db";
import type { LiveLeaderboard, LiveStanding, MatchRow, PolicyRow, TrackId } from "./types";


interface ExpandedGame {
  a: number;
  b: number;
  s: number;
  seedKey: string;
}

function expandMatchToGames(m: MatchRow, idxA: number, idxB: number): ExpandedGame[] {
  const weight = Math.max(1, Math.round(m.weight || 1));
  const seedKey = m.seed != null ? `${Math.min(idxA, idxB)}-${Math.max(idxA, idxB)}-${m.seed}` : `${m.id}`;

  if (weight === 1) {
    return [{ a: idxA, b: idxB, s: m.score_a, seedKey }];
  }

  // For aggregated episode batches (e.g. 512 Isaac episodes or 64 GRF episodes),
  // cap expansion per row to keep Bradley-Terry + bootstrap fast while preserving exact proportions.
  const scaled = Math.min(weight, 64);
  const wins = Math.round(m.score_a * scaled);
  const out: ExpandedGame[] = [];
  for (let i = 0; i < scaled; i++) {
    out.push({
      a: idxA,
      b: idxB,
      s: i < wins ? 1 : 0,
      seedKey: `${seedKey}-${i}`,
    });
  }
  return out;
}

export function computeLeaderboard(track: TrackId): LiveLeaderboard {
  const policies = getPolicies(track);
  const policyMap = new Map<string, PolicyRow>(policies.map((p) => [p.id, p]));
  const matches = getRatedMatchesByTrack(track);

  const participantIds = new Set<string>();
  for (const m of matches) {
    if (m.policy_a_id === m.policy_b_id) continue;
    participantIds.add(m.policy_a_id);
    participantIds.add(m.policy_b_id);
  }

  const participants = [...participantIds];
  const idxMap = new Map<string, number>(participants.map((id, i) => [id, i]));
  const n = participants.length;

  const stats = new Map<string, { w: number; d: number; l: number; gf: number; ga: number; games: number }>();
  const h2hRaw = new Map<string, { scoreSum: number; games: number; w: number; d: number; l: number }>();
  const clusterMap = new Map<string, Game[]>();
  const allGames: Game[] = [];
  let totalEpisodes = 0;

  for (const m of matches) {
    if (m.policy_a_id === m.policy_b_id) continue;
    const ia = idxMap.get(m.policy_a_id);
    const ib = idxMap.get(m.policy_b_id);
    if (ia == null || ib == null) continue;

    const w = Math.max(1, m.weight || 1);
    totalEpisodes += w;

    // Fractional W/D/L accounting
    const isSingle = w === 1;
    const winsA = isSingle ? (m.score_a > 0.75 ? 1 : 0) : Math.round(m.goals_a);
    const winsB = isSingle ? (m.score_a < 0.25 ? 1 : 0) : Math.round(m.goals_b);
    const draws = isSingle ? (m.score_a >= 0.25 && m.score_a <= 0.75 ? 1 : 0) : Math.max(0, w - winsA - winsB);

    const sa = stats.get(m.policy_a_id) ?? { w: 0, d: 0, l: 0, gf: 0, ga: 0, games: 0 };
    sa.w += winsA;
    sa.d += draws;
    sa.l += winsB;
    sa.gf += m.goals_a;
    sa.ga += m.goals_b;
    sa.games += w;
    stats.set(m.policy_a_id, sa);

    const sb = stats.get(m.policy_b_id) ?? { w: 0, d: 0, l: 0, gf: 0, ga: 0, games: 0 };
    sb.w += winsB;
    sb.d += draws;
    sb.l += winsA;
    sb.gf += m.goals_b;
    sb.ga += m.goals_a;
    sb.games += w;
    stats.set(m.policy_b_id, sb);

    // H2H both directions
    const kAB = `${m.policy_a_id}|${m.policy_b_id}`;
    const pAB = h2hRaw.get(kAB) ?? { scoreSum: 0, games: 0, w: 0, d: 0, l: 0 };
    pAB.scoreSum += m.score_a * w;
    pAB.games += w;
    pAB.w += winsA;
    pAB.d += draws;
    pAB.l += winsB;
    h2hRaw.set(kAB, pAB);

    const kBA = `${m.policy_b_id}|${m.policy_a_id}`;
    const pBA = h2hRaw.get(kBA) ?? { scoreSum: 0, games: 0, w: 0, d: 0, l: 0 };
    pBA.scoreSum += (1 - m.score_a) * w;
    pBA.games += w;
    pBA.w += winsB;
    pBA.d += draws;
    pBA.l += winsA;
    h2hRaw.set(kBA, pBA);

    const expanded = expandMatchToGames(m, ia, ib);
    for (const g of expanded) {
      allGames.push({ a: g.a, b: g.b, s: g.s });
      const list = clusterMap.get(g.seedKey) ?? [];
      list.push({ a: g.a, b: g.b, s: g.s });
      clusterMap.set(g.seedKey, list);
    }
  }

  let standings: LiveStanding[] = [];
  if (n >= 2 && allGames.length > 0) {
    const nonRandomBaselines = participants
      .map((id, i) => ({ id, i, kind: policyMap.get(id)?.kind }))
      .filter((x) => {
        return x.kind === "baseline" && x.id !== "random" && x.id !== "grf-random" && x.id !== "grf-idle";
      })
      .map((x) => x.i);
    const ref = nonRandomBaselines.length > 0 ? nonRandomBaselines : participants.map((_, i) => i);
    const scale = (raw: number[]) => {
      const m = ref.reduce((t, idx) => t + raw[idx], 0) / ref.length;
      return raw.map((x) => x - m + 1500);
    };

    const elos = scale(fitBradleyTerry(n, allGames, 2, 1200));
    const clusters = [...clusterMap.values()];
    const rng = makeRng(42);
    const bootSamples = clusters.length > 400 ? 100 : 200;
    const refits: number[][] = [];
    for (let s = 0; s < bootSamples; s++) {
      const sample: Game[] = [];
      for (let k = 0; k < clusters.length; k++) {
        sample.push(...clusters[Math.floor(rng() * clusters.length)]);
      }
      refits.push(scale(fitBradleyTerry(n, sample, 2, 250)));
    }

    standings = participants
      .map((id, i) => {
        const p = policyMap.get(id);
        const st = stats.get(id) ?? { w: 0, d: 0, l: 0, gf: 0, ga: 0, games: 0 };
        const [lo, hi] = percentile95(refits.map((r) => r[i]));
        let ahead = 0;
        let behind = 0;
        for (let j = 0; j < n; j++) {
          if (j === i) continue;
          const [dlo, dhi] = percentile95(refits.map((r) => r[j] - r[i]));
          if (dlo > 0) ahead++;
          if (dhi < 0) behind++;
        }
        let authors: string[] = [];
        try {
          authors = p ? JSON.parse(p.authors) : [];
        } catch {
          authors = [];
        }
        return {
          id,
          name: p?.name ?? id,
          kind: p?.kind ?? "submission",
          authors,
          policyFormat: p?.policy_format ?? "grf-pt",
          controlArm: p?.control_arm ?? null,
          elo: Math.round(elos[i]),
          lo: Math.round(lo),
          hi: Math.round(hi),
          rankLo: ahead + 1,
          rankHi: n - behind,
          games: st.games,
          w: st.w,
          d: st.d,
          l: st.l,
          gf: +st.gf.toFixed(1),
          ga: +st.ga.toFixed(1),
          scorePct: st.games > 0 ? +(((st.w + st.d * 0.5) / st.games) * 100).toFixed(1) : 0,
          validationStatus: p?.validation_status ?? "valid",
          createdAt: p?.created_at ?? new Date().toISOString(),
          repoUrl: p?.repo_url ?? null,
          description: p?.description ?? null,
        };
      })
      .sort((a, b) => b.elo - a.elo);
  }

  const h2h: LiveLeaderboard["h2h"] = {};
  for (const [k, v] of h2hRaw) {
    const [a, b] = k.split("|");
    (h2h[a] ??= {})[b] = {
      score: +(v.scoreSum / Math.max(1, v.games)).toFixed(3),
      games: v.games,
      w: v.w,
      d: v.d,
      l: v.l,
    };
  }

  const ratedSet = new Set(standings.map((s) => s.id));
  const unratedPolicies = policies
    .filter((p) => !ratedSet.has(p.id))
    .map((p) => {
      let authors: string[] = [];
      try {
        authors = JSON.parse(p.authors);
      } catch {
        authors = [];
      }
      return {
        id: p.id,
        name: p.name,
        kind: p.kind,
        authors,
        policyFormat: p.policy_format,
        controlArm: p.control_arm,
        validationStatus: p.validation_status,
        createdAt: p.created_at,
        description: p.description,
      };
    });

  const replayByPolicy: Record<string, string> = {};
  if (track === "puffer-grf") {
    for (const clip of grfClips()) {
      replayByPolicy[clip.attackerId] ??= clip.replayUrl;
      replayByPolicy[clip.defenderId] ??= clip.replayUrl;
    }
  }

  return {
    track,
    replayByPolicy,
    updatedAt: new Date().toISOString(),
    totalMatches: matches.length,
    totalEpisodes,
    standings,
    unratedPolicies,
    h2h,
  };
}

export function computeHeadToHead(track: TrackId, policyAId: string, policyBId: string) {
  const board = computeLeaderboard(track);
  const standingA = board.standings.find((s) => s.id === policyAId) ?? null;
  const standingB = board.standings.find((s) => s.id === policyBId) ?? null;

  const ratedMatches = getRatedMatchesByTrack(track).filter(
    (m) =>
      (m.policy_a_id === policyAId && m.policy_b_id === policyBId) ||
      (m.policy_a_id === policyBId && m.policy_b_id === policyAId),
  );
  const allPairMatches = getMatchesByTrack(track).filter(
    (m) =>
      (m.policy_a_id === policyAId && m.policy_b_id === policyBId) ||
      (m.policy_a_id === policyBId && m.policy_b_id === policyAId),
  );
  const ratedIds = new Set(ratedMatches.map(m => m.id));
  const matches = ratedMatches.length > 0 ? ratedMatches : allPairMatches;
  const previewOnly = ratedMatches.length === 0 && allPairMatches.length > 0;

  let totalEpisodes = 0;
  let scoreASum = 0;
  let winsA = 0;
  let draws = 0;
  let winsB = 0;
  let asRedGames = 0;
  let asRedScore = 0;
  let asBlueGames = 0;
  let asBlueScore = 0;

  const byCondition: Record<string, { games: number; scoreSum: number; winsA: number; draws: number; winsB: number }> = {};

  for (const m of matches) {
    const aIsRed = m.policy_a_id === policyAId;
    const w = Math.max(1, m.weight || 1);
    const sA = aIsRed ? m.score_a : 1 - m.score_a;
    const isSingle = w === 1;
    const wa = isSingle ? (sA > 0.75 ? 1 : 0) : Math.round(aIsRed ? m.goals_a : m.goals_b);
    const wb = isSingle ? (sA < 0.25 ? 1 : 0) : Math.round(aIsRed ? m.goals_b : m.goals_a);
    const dr = isSingle ? (sA >= 0.25 && sA <= 0.75 ? 1 : 0) : Math.max(0, w - wa - wb);

    totalEpisodes += w;
    scoreASum += sA * w;
    winsA += wa;
    draws += dr;
    winsB += wb;

    if (aIsRed) {
      asRedGames += w;
      asRedScore += sA * w;
    } else {
      asBlueGames += w;
      asBlueScore += sA * w;
    }

    const cond = m.condition || "default";
    const c = (byCondition[cond] ??= { games: 0, scoreSum: 0, winsA: 0, draws: 0, winsB: 0 });
    c.games += w;
    c.scoreSum += sA * w;
    c.winsA += wa;
    c.draws += dr;
    c.winsB += wb;
  }

  const eloDiff = standingA && standingB ? standingA.elo - standingB.elo : null;
  const expectedWinProb = eloDiff != null ? +(1 / (1 + Math.pow(10, -eloDiff / 400))).toFixed(3) : null;

  return {
    track,
    policyA: standingA,
    policyB: standingB,
    eloDiff,
    expectedWinProb,
    previewOnly,
    direct: {
      matchRows: matches.length,
      episodes: totalEpisodes,
      scoreA: totalEpisodes > 0 ? +(scoreASum / totalEpisodes).toFixed(3) : null,
      winsA,
      draws,
      winsB,
      asRed: { games: asRedGames, score: asRedGames > 0 ? +(asRedScore / asRedGames).toFixed(3) : null },
      asBlue: { games: asBlueGames, score: asBlueGames > 0 ? +(asBlueScore / asBlueGames).toFixed(3) : null },
    },
    byCondition: Object.entries(byCondition).map(([condition, v]) => ({
      condition,
      games: v.games,
      scoreA: +(v.scoreSum / Math.max(1, v.games)).toFixed(3),
      winsA: v.winsA,
      draws: v.draws,
      winsB: v.winsB,
    })),
    // Preserve the rated breakdown above while listing watchable trials separately.
    recentMatches: allPairMatches.filter(m => previewOnly || ratedIds.has(m.id) || m.replay_url).slice(0, 40).map((m) => {
      const aIsRed = m.policy_a_id === policyAId;
      return {
        id: m.id,
        comparisonId: m.comparison_id,
        rated: ratedIds.has(m.id),
        seed: m.seed,
        condition: m.condition,
        sideA: aIsRed ? "red" : "blue",
        goalsA: aIsRed ? m.goals_a : m.goals_b,
        goalsB: aIsRed ? m.goals_b : m.goals_a,
        scoreA: aIsRed ? m.score_a : +(1 - m.score_a).toFixed(3),
        weight: m.weight,
        ticks: m.ticks,
        replayUrl: m.replay_url,
        createdAt: m.created_at,
      };
    }),
  };
}
