import Tracks from "../Tracks";
import { useCallback, useEffect, useRef, useState } from "react";
import { COMPETITION_TRACKS, type CompetitionTrackId } from "../../lib/site";

type TabId = "run" | "diff" | "queue";
type RunMode = "pair" | "vs-field" | "round-robin";

interface PolicyItem {
  id: string;
  track: CompetitionTrackId;
  name: string;
  authors: string[];
  kind: "baseline" | "submission";
  policyFormat: string;
  controlArm: string | null;
  validationStatus: string;
  hasFile: boolean;
  canRun: boolean;
  approved: boolean;
  createdAt: string;
}

interface ComparisonItem {
  id: string;
  batchId: string | null;
  replayUrls?: string[];
  track: CompetitionTrackId;
  policyAId: string;
  policyBId: string;
  policyAName: string;
  policyBName: string;
  runner: string;
  rated: boolean;
  status: "queued" | "running" | "completed" | "failed";
  modalCallId: string | null;
  episodes: number;
  seed: number;
  swapSides: boolean;
  winsA: number;
  draws: number;
  winsB: number;
  goalsA: number;
  goalsB: number;
  scoreA: number | null;
  details: any;
  logs: string | null;
  error: string | null;
  createdAt: string;
  completedAt: string | null;
}

interface H2HResponse {
  track: CompetitionTrackId;
  policyA: any;
  policyB: any;
  eloDiff: number | null;
  expectedWinProb: number | null;
  previewOnly: boolean;
  direct: {
    matchRows: number;
    episodes: number;
    scoreA: number | null;
    winsA: number;
    draws: number;
    winsB: number;
    asRed: { games: number; score: number | null };
    asBlue: { games: number; score: number | null };
  };
  byCondition: { condition: string; games: number; scoreA: number; winsA: number; draws: number; winsB: number }[];
  recentMatches: {
    id: string;
    seed: number | null;
    condition: string | null;
    sideA: "red" | "blue";
    goalsA: number;
    goalsB: number;
    scoreA: number;
    weight: number;
    ticks: number | null;
    replayUrl: string | null;
    rated: boolean;
    createdAt: string;
  }[];
}

const EPISODE_PRESETS: Record<CompetitionTrackId, number[]> = {
  "puffer-grf": [8, 16, 32],
  quadruped: [8, 16, 32],
};

function runnerDisplayLabel(runner: string, modalMode?: string): string {
  if (modalMode === "simulated") return "Simulated preview";
  if (runner === "imported") return "Imported eval";
  if (runner === "isaac-lab") return "Isaac Lab";
  if (runner === "modal-grf") return "GRF · Modal";
  return "Preview runner";
}

function ReplayLinks({ series }: { series: ComparisonItem }) {
  return series.replayUrls?.map((url, i, urls) => (
    <a key={url} href={url} className="inline-block mr-2 py-1 text-xs font-bold text-cyan hover:underline">
      ▶ Replay{urls.length > 1 ? " " + (i + 1) : ""}
    </a>
  ));
}

function prettyCondition(cond: string): string {
  return cond
    .replace(/^adr:difficulty:/, "Difficulty ")
    .replace(/^adr:full$/, "Full ADR")
    .replace(/^d([0-9.]+)$/, "Difficulty $1")
    .replace(/^field$/, "Whole field")
    .replace(/^def([0-9.]+)$/, "Defence $1");
}

export default function CompareApp() {
  const [track, setTrack] = useState<CompetitionTrackId>("puffer-grf");
  const [tab, setTab] = useState<TabId>("run");
  const [runMode, setRunMode] = useState<RunMode>("pair");

  const [runCapacity, setRunCapacity] = useState(true);
  const [policies, setPolicies] = useState<PolicyItem[]>([]);
  const [eloMap, setEloMap] = useState<Record<string, number>>({});
  const [comparisons, setComparisons] = useState<ComparisonItem[]>([]);
  const [recentJobIds, setRecentJobIds] = useState<string[]>([]);
  const [modalStatus, setModalStatus] = useState<{
    configured: boolean;
    reachable: boolean;
    mode?: "live" | "simulated";
    error?: string;
  } | null>(null);

  const [policyA, setPolicyA] = useState("");
  const [policyB, setPolicyB] = useState("");
  const [selectedMulti, setSelectedMulti] = useState<string[]>([]);
  const [episodes, setEpisodes] = useState(8);
  const [seed, setSeed] = useState(2026);
  const [swapSides, setSwapSides] = useState(true);
  const [selectedConditions, setSelectedConditions] = useState<string[]>(["adr:difficulty:0.5", "adr:difficulty:1.0"]);

  const [launching, setLaunching] = useState(false);
  const [banner, setBanner] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  const [h2h, setH2h] = useState<H2HResponse | null>(null);
  const [loadingH2h, setLoadingH2h] = useState(false);

  const [operatorKey,setOperatorKey] = useState("");
  const [importFile, setImportFile] = useState<File | null>(null);
  const [importing, setImporting] = useState(false);
  const [ready, setReady] = useState(false);
  const loadSeqRef = useRef(0);

  const trackMeta = COMPETITION_TRACKS[track];

  const loadData = useCallback(async (t: CompetitionTrackId) => {
    const seq = ++loadSeqRef.current;
    try {
      const [polRes, lbRes, cmpRes] = await Promise.all([
        fetch(`/api/policies?track=${t}`).then((r) => r.json()),
        fetch(`/api/leaderboard?track=${t}`).then((r) => r.json()),
        fetch(`/api/comparisons?track=${t}&limit=50&series=${encodeURIComponent(new URLSearchParams(location.search).get("series") || "")}`).then((r) => r.json()),
      ]);
      if (seq !== loadSeqRef.current) return;
      const pols: PolicyItem[] = polRes.policies || [];
      setPolicies(pols);
      setRunCapacity(polRes.runCapacity !== false);
      const map: Record<string, number> = {};
      for (const s of lbRes.standings || []) map[s.id] = s.elo;
      setEloMap(map);
      setComparisons(cmpRes.comparisons || []);

      // Prefer a default pair that actually has direct meetings so Head-to-head opens populated
      let bestA = pols[0]?.id || "";
      let bestB = pols[1]?.id || pols[0]?.id || "";
      const standings: { id: string }[] = lbRes.standings || [];
      const h2hObj: Record<string, Record<string, { games: number }>> = lbRes.h2h || {};
      if (standings.length >= 2) {
        let bestGames = -1;
        for (const s of standings.slice(0, 6)) {
          const opps = h2hObj[s.id] || {};
          for (const [oppId, rec] of Object.entries(opps)) {
            if (oppId !== s.id && rec.games > bestGames) {
              bestGames = rec.games;
              bestA = s.id;
              bestB = oppId;
            }
          }
        }
      }

      if (new URLSearchParams(location.search).get("tab") !== "diff" && pols.some(p=>p.canRun)) {
        bestA = pols.find(p=>p.canRun)!.id;
        const requested = new URLSearchParams(location.search).get("a") || bestA;
        bestB = pols.find(p=>p.id !== requested && (p.id === "grf-bot-hard" || p.approved))?.id || bestB;
      }
      setPolicyA((prev) => (pols.some((p) => p.id === prev) ? prev : bestA));
      setPolicyB((prev) => {
        if (pols.some((p) => p.id === prev)) return prev;
        return bestB;
      });
      setSelectedMulti((prev) => {
        const valid = prev.filter((id) => pols.some((p) => p.id === id));
        return valid.length >= 2 ? valid : pols.slice(0, Math.min(4, pols.length)).map((p) => p.id);
      });
    } catch {}
  }, []);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const qTrack = params.get("track") as CompetitionTrackId | null;
    const qA = params.get("a");
    if (params.get("series")) setRecentJobIds([params.get("series")!]);
    const qB = params.get("b");
    const qTab = params.get("tab") as TabId | null;

    const initialTrack = qTrack && Object.hasOwn(COMPETITION_TRACKS,qTrack) ? qTrack : "puffer-grf";
    const meta = COMPETITION_TRACKS[initialTrack];
    setTrack(initialTrack);
    setEpisodes(meta.defaultEpisodes);
    setSelectedConditions(meta.id === "quadruped" ? ["field"] : ["adr:difficulty:0.5"]);
    if (qA) setPolicyA(qA);
    if (qB) setPolicyB(qB);
    if (qTab && ["run", "diff", "queue"].includes(qTab)) setTab(qTab);
    setReady(true);

    fetch("/api/health")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => setModalStatus(d?.modal || null))
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!ready) return;
    loadData(track);
  }, [ready, track, loadData]);

  const loadH2h = useCallback(async () => {
    if (!policyA || !policyB || policyA === policyB) {
      setH2h(null);
      return;
    }
    setLoadingH2h(true);
    try {
      const res = await fetch(
        `/api/compare/head-to-head?track=${track}&a=${encodeURIComponent(policyA)}&b=${encodeURIComponent(policyB)}`,
      );
      if (res.ok) setH2h(await res.json());
    } finally {
      setLoadingH2h(false);
    }
  }, [track, policyA, policyB]);

  useEffect(() => {
    const hasRunning = comparisons.some((c) => c.status === "running" || c.status === "queued");
    if (!hasRunning) return;
    const timer = setInterval(() => {
      loadData(track);
      if (tab === "diff") loadH2h();
    }, 4000);
    return () => clearInterval(timer);
  }, [comparisons, track, tab, loadData, loadH2h]);

  // Keep the status banner synced once launched jobs finish
  useEffect(() => {
    if (recentJobIds.length === 0) return;
    const tracked = comparisons.filter((c) => recentJobIds.includes(c.id));
    if (tracked.length === 0) return;
    const done = tracked.filter((c) => c.status === "completed").length;
    const failed = tracked.filter((c) => c.status === "failed").length;
    const running = tracked.filter((c) => c.status === "running" || c.status === "queued").length;
    if (running === 0) {
      const anySim = tracked.some((c) => c.modalCallId?.startsWith("sim-"));
      setBanner({
        kind: failed > 0 && done === 0 ? "err" : "ok",
        text:
          failed > 0 && done === 0
            ? tracked[0]?.error || "Comparison failed"
            : anySim
              ? `Completed ${done}/${tracked.length} preview series (unrated).`
              : tracked.length === 1 ? "Series complete. Results saved." : `Completed ${done}/${tracked.length} series${failed ? `, ${failed} failed` : ""}.`,
      });
    }
  }, [comparisons, recentJobIds]);

  useEffect(() => {
    if (tab === "diff") loadH2h();
  }, [tab, loadH2h]);

  const handleTrackSwitch = (next: CompetitionTrackId) => {
    const meta = COMPETITION_TRACKS[next];
    history.replaceState(null,"", "?track="+next+"&tab="+tab);
    setTrack(next);
    setRecentJobIds([]);
    setPolicies([]);
    setComparisons([]);
    setH2h(null);
    setSwapSides(true);
    setPolicyA(""); setPolicyB("");
    setEpisodes(meta.defaultEpisodes);
    setSelectedConditions(meta.id === "quadruped" ? ["field"] : ["adr:difficulty:0.5"]);
    setBanner(null);
  };

  const toggleCondition = (condId: string) => {
    setSelectedConditions((prev) =>
      prev.includes(condId) ? (prev.length > 1 ? prev.filter((c) => c !== condId) : prev) : [...prev, condId],
    );
  };

  const toggleMulti = (id: string) => {
    setSelectedMulti((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const runComparison = async (e?: React.SubmitEvent<HTMLFormElement>) => {
    e?.preventDefault();
    if (native && !runCapacity) return;
    setBanner(null);
    setLaunching(true);
    try {
      const payload: any = {
        track,
        mode: runMode,
        execution: native ? "native" : "preview",
        rated: false,
        episodes,
        seed,
        swapSides: native && opponent?.policyFormat === "builtin-bot" ? false : swapSides,
        conditions: selectedConditions,
      };
      if (runMode === "pair") {
        payload.policyAId = policyA;
        payload.policyBId = policyB;
      } else if (runMode === "vs-field") {
        payload.policyAId = policyA;
      } else {
        payload.policyIds = selectedMulti;
      }

      const res = await fetch("/api/comparisons", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) {
        setBanner({ kind: "err", text: data.error || `Request failed (${res.status})` });
      } else {
        const doneCount = (data.comparisons || []).filter((c: ComparisonItem) => c.status === "completed").length;
        const failCount = (data.comparisons || []).filter((c: ComparisonItem) => c.status === "failed").length;
        const runCount = (data.comparisons || []).filter((c: ComparisonItem) => c.status === "running" || c.status === "queued").length;
        if (data.count === 1) history.replaceState(null,"", `?track=${track}&a=${policyA}&b=${policyB}&series=${data.comparisons[0].id}`);
        setRecentJobIds((data.comparisons || []).map((c: ComparisonItem) => c.id));
        setBanner({
          kind: failCount > 0 && doneCount === 0 && runCount === 0 ? "err" : "ok",
          text:
            failCount > 0 && doneCount === 0 && runCount === 0
              ? data.comparisons[0]?.error || "Comparison failed"
              : `Started ${data.count} series: ${doneCount} completed, ${runCount} running${failCount ? `, ${failCount} failed` : ""}.`,
        });
        await loadData(track);
        if (tab === "diff") await loadH2h();
      }
    } catch (err) {
      setBanner({ kind: "err", text: err instanceof Error ? err.message : "Network error" });
    } finally {
      setLaunching(false);
    }
  };

  const handleImportJson = async (e: React.SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!importFile) return;
    setImporting(true);
    setBanner(null);
    try {
      const fd = new FormData();
      fd.append("file", importFile);
      const res = await fetch("/api/comparisons/import", { method: "POST", body: fd, headers:{"x-admin-key":operatorKey} });
      const data = await res.json();
      if (!res.ok) {
        setBanner({ kind: "err", text: data.error || "Import failed" });
      } else {
        setBanner({ kind: "ok", text: data.summary });
        setImportFile(null);
        setOperatorKey("");
        if (data.track && data.track !== track) setTrack(data.track);
        else await loadData(track);
      }
    } catch (err) {
      setBanner({ kind: "err", text: err instanceof Error ? err.message : "Import error" });
    } finally {
      setImporting(false);
    }
  };

  const fmtPolLabel = (p: PolicyItem) => {
    const elo = eloMap[p.id] != null ? ` · ${eloMap[p.id]}` : "";
    const tag = p.policyFormat==="python-wasi" ? (p.approved ? " · Python" : " · Python (review)") : p.hasFile && p.validationStatus==="valid" ? " · validated" : p.policyFormat==="builtin-bot" ? " · bot" : "";
    return p.name + elo + tag;
  };

  const opponent = policies.find(p=>p.id===policyB);
  const native = runMode==="pair" && policies.some(p=>p.id===policyA && p.canRun) &&
    (opponent?.policyFormat==="builtin-bot" || (opponent?.hasFile && opponent.approved));
  const evalChipGood = native;
  const evalChipText = native && modalStatus?.reachable===false ? "Worker offline" : native ? (track==="quadruped" ? "Isaac Lab queue" : "GRF on Modal") : "Simulated preview";
  const runTitle = runMode === "pair" ? "Head-to-head" : runMode === "vs-field" ? "One vs. field" : "Round-robin";
  const hasReplays = Boolean(h2h?.recentMatches?.some((m) => m.replayUrl));

  return (
    <div className="flex min-w-0 flex-col gap-6">
      <Tracks track={track} onChange={handleTrackSwitch}/>

      {/* Underline tab bar */}
      <div className="flex gap-4 sm:gap-6 overflow-x-auto border-b border-line" role="tablist" aria-label="Comparison view">
        {(
          [
            ["run", "New series"],
            ["diff", "Head-to-head"],
            ["queue", "Queue & import"],
          ] as [TabId, string][]
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            onClick={() => setTab(id)}
            className={`whitespace-nowrap border-b-[3px] pb-2.5 text-xs sm:text-sm font-semibold transition-colors ${
              tab === id ? "border-accent text-fg" : "border-transparent text-muted hover:text-fg"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {banner && (
        <div
          className={`rounded-xl border px-4 py-3 text-sm ${
            banner.kind === "ok"
              ? "border-good/40 bg-good/10 text-good"
              : "border-bad/40 bg-bad/10 text-bad"
          }`}
        >
          {banner.text}
        </div>
      )}

      {tab === "run" && <>
                {/* Live output for recently launched jobs */}
                {recentJobIds.length > 0 && (() => {
                  const activeJobs = comparisons.filter((c) => recentJobIds.includes(c.id));
                  if (!activeJobs.length) return null;
                  return (
                    <div className="flex flex-col gap-3">
                      <p className="eyebrow">Series details</p>
                      {activeJobs.map((job) => (
                        <div key={job.id} className="rounded-xl border border-line bg-surface p-5 text-sm [overflow-wrap:anywhere]">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-semibold text-fg">
                              {job.policyAName} <span className="text-subtle">vs</span> {job.policyBName}
                            </span>
                            <span
                              className={`chip !h-5 !text-[0.65rem] ${
                                job.status === "completed"
                                  ? "!text-good"
                                  : job.status === "failed"
                                    ? "!text-bad"
                                    : "!text-warn animate-pulse"
                              }`}
                            >
                              {job.status === "running" ? "running…" : job.status}
                            </span>
                          </div>
                          {job.status === "completed" && job.scoreA != null && (
                            <div className="mt-2">
                              <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-xs">
                                <span className="font-semibold text-red">
                                  {job.policyAName}: {job.winsA}W
                                </span>
                                <span className="text-subtle">
                                  {job.draws}D · A score share {(job.scoreA * 100).toFixed(1)}%
                                </span>
                                <span className="font-semibold text-cyan">
                                  {job.policyBName}: {job.winsB}W
                                </span>
                              </div>
                              <div className="mt-1.5 flex h-2 overflow-hidden rounded-full bg-surface-3">
                                <div className="bg-red" style={{ width: `${Math.round(job.scoreA * 100)}%` }} />
                                <div className="flex-1 bg-cyan" />
                              </div>
                            </div>
                          )}
                          <p className="my-2 font-bold">{job.modalCallId?.startsWith("sim-") ? "Simulated preview" : runnerDisplayLabel(job.runner)} · {job.rated?"Rated":"Unrated"} · {job.episodes} episodes · {job.id}</p>
                          <ReplayLinks series={job}/>
                          {job.details?.sha256 && <p className="font-mono">SHA-256 {Object.entries(job.details.sha256).map(([key,val])=>key.toUpperCase()+" "+String(val).slice(0,12)).join(" · ")}</p>}
                          {job.error && <p className="text-bad">{job.error}</p>}
                          {job.logs && (
                            <pre className="mt-2 max-h-28 overflow-y-auto whitespace-pre-wrap break-words rounded-lg bg-surface p-2 font-mono text-[0.68rem] text-muted">
                              {job.logs}
                            </pre>
                          )}
                        </div>
                      ))}
                    </div>
                  );
                })()}

      </>}
      {/* TAB 1: RUN */}
      {tab === "run" && (
        <div className="grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,0.85fr)]">
          <form onSubmit={runComparison} className="card min-w-0 p-5 sm:p-6">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <div className="min-w-0">
                <p className="eyebrow">{trackMeta.fullName}</p>
                <h2 className="h-display mt-1 text-3xl">{runTitle}</h2>
              </div>
              <span className={"chip "+(evalChipGood?"!text-good":"!text-warn")}>{evalChipText}</span>
            </div>

            {/* Compact mode buttons inside card body */}
            <div className="mt-4 flex flex-wrap gap-1.5" role="group" aria-label="Series format">
              {(
                [
                  ["pair", "1v1 series"],
                  ["vs-field", "1 vs field"],
                  ["round-robin", "Round-robin"],
                ] as [RunMode, string][]
              ).map(([m, label]) => (
                <button
                  key={m}
                  type="button"
                  aria-pressed={runMode === m}
                  onClick={() => setRunMode(m)}
                  className={`rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors ${
                    runMode === m
                      ? "border-fg bg-surface-2 text-fg dark:border-accent"
                      : "border-line bg-transparent text-muted hover:border-line-strong hover:text-fg"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            {policies.length < 2 ? (
              <div className="mt-5 rounded-xl border border-line bg-bg-sunk p-4 text-sm text-muted">
                <p>
                  This track has <strong className="text-fg">{policies.length}</strong> registered polic
                  {policies.length === 1 ? "y" : "ies"}.{" "}
                  <a href={`/submit/?track=${track}`} className="font-semibold text-fg underline">
                    Submit a policy
                  </a>{" "}
                  or{" "}
                  <button type="button" onClick={() => setTab("queue")} className="font-semibold text-fg underline">
                    import offline eval JSON
                  </button>{" "}
                  to compare policies here.
                </p>
              </div>
            ) : (
              <>
                {runMode === "pair" && (
                  <div className="mt-5 grid grid-cols-[minmax(0,1fr)] gap-4 sm:grid-cols-2">
                    <label className="flex min-w-0 flex-col gap-1.5 text-sm">
                      <span className="flex items-center gap-1.5 font-semibold text-fg">
                        <span className="h-2.5 w-2.5 shrink-0 rounded-full bg-red" /> Policy A
                      </span>
                      <select
                        value={policyA}
                        onChange={(e) => setPolicyA(e.target.value)}
                        className="w-full min-w-0 max-w-full truncate rounded-lg border border-line-strong bg-surface px-3 py-2.5 text-sm text-fg"
                      >
                        {policies.map((p) => (
                          <option key={p.id} value={p.id}>
                            {fmtPolLabel(p)}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="flex min-w-0 flex-col gap-1.5 text-sm">
                      <span className="flex items-center gap-1.5 font-semibold text-fg">
                        <span className="h-2.5 w-2.5 shrink-0 rounded-full bg-cyan" /> Policy B
                      </span>
                      <select
                        value={policyB}
                        onChange={(e) => setPolicyB(e.target.value)}
                        className="w-full min-w-0 max-w-full truncate rounded-lg border border-line-strong bg-surface px-3 py-2.5 text-sm text-fg"
                      >
                        {policies.map((p) => (
                          <option key={p.id} value={p.id}>
                            {fmtPolLabel(p)}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                )}

                {runMode === "vs-field" && (
                  <div className="mt-5">
                    <label className="flex min-w-0 flex-col gap-1.5 text-sm">
                      <span className="font-semibold text-fg">Challenger policy</span>
                      <select
                        value={policyA}
                        onChange={(e) => setPolicyA(e.target.value)}
                        className="w-full min-w-0 max-w-full truncate rounded-lg border border-line-strong bg-surface px-3 py-2.5 text-sm text-fg"
                      >
                        {policies.map((p) => (
                          <option key={p.id} value={p.id}>
                            {fmtPolLabel(p)}
                          </option>
                        ))}
                      </select>
                    </label>
                    <p className="mt-2 text-xs text-subtle">
                      Plays {Math.min(12, Math.max(0, policies.length - 1))} pairwise series against all other policies on {trackMeta.label}.
                    </p>
                  </div>
                )}

                {runMode === "round-robin" && (
                  <div className="mt-5">
                    <p className="text-sm font-semibold text-fg">
                      Select 2–8 policies ({selectedMulti.length} selected → {(selectedMulti.length * (selectedMulti.length - 1)) / 2} pairs)
                    </p>
                    <div className="mt-2.5 grid max-h-56 grid-cols-[minmax(0,1fr)] gap-2 overflow-y-auto rounded-xl border border-line bg-bg-sunk p-3 sm:grid-cols-2">
                      {policies.map((p) => {
                        const checked = selectedMulti.includes(p.id);
                        return (
                          <label
                            key={p.id}
                            className={`flex min-w-0 cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-xs ${
                              checked ? "border-fg bg-surface dark:border-accent" : "border-transparent hover:bg-surface/60"
                            }`}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleMulti(p.id)}
                              className="shrink-0 accent-[var(--accent)]"
                            />
                            <span className="min-w-0 truncate font-medium text-fg">{p.name}</span>
                            {eloMap[p.id] != null && <span className="ml-auto font-mono text-subtle">{eloMap[p.id]}</span>}
                          </label>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Episode presets + side swap */}
                <div className="mt-5 flex flex-wrap items-center justify-between gap-4">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-semibold text-subtle">Episodes:</span>
                    {EPISODE_PRESETS[track].map((n) => (
                      <button
                        key={n}
                        type="button"
                        aria-pressed={episodes === n}
                        onClick={() => setEpisodes(n)}
                        className={`rounded-lg border px-2.5 py-1 font-mono text-xs font-semibold tabular ${
                          episodes === n
                            ? "border-fg bg-surface-2 text-fg dark:border-accent"
                            : "border-line text-muted hover:border-line-strong hover:text-fg"
                        }`}
                      >
                        {n}
                      </button>
                    ))}
                  </div>
                  {(!native || (track!=="quadruped" && opponent?.policyFormat!=="builtin-bot")) && <label className="flex cursor-pointer items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={swapSides}
                      onChange={(e) => setSwapSides(e.target.checked)}
                      className="h-4 w-4 accent-[var(--accent)]"
                    />
                    <span className="font-medium text-fg">Swap sides</span>
                  </label>}
                </div>
                <p className="mt-1.5 text-xs text-subtle">
                  {native && opponent?.policyFormat==="builtin-bot" ? "Policy A attacks. The built-in bot defends." : native && track==="quadruped" ? "Each start is played twice with sides reversed. An operator starts the GPU job." : swapSides ? "Each team plays both sides." : "Policy A starts on red."}
                  {" "}This series is unrated.
                </p>

                {/* Primary CTA right above advanced options */}
                <div className="mt-5 flex flex-col gap-2.5 sm:flex-row sm:items-center">
                  <button type="submit" disabled={launching || (native && !runCapacity) || (runMode==="pair" && policyA===policyB)} className="btn btn-primary h-11 px-6 disabled:opacity-60">
                    {launching
                      ? "Starting…"
                      : native && !runCapacity ? "Run limit reached"
                      : !evalChipGood
                        ? "Run preview"
                        : native && track==="quadruped" ? "Queue Isaac Lab match" : runMode === "pair"
                          ? "Run head-to-head"
                          : "Run new series"}
                  </button>
                  {runMode === "pair" && policyA && policyB && policyA !== policyB && (
                    <button type="button" onClick={() => setTab("diff")} className="btn btn-ghost h-11">
                      View head-to-head →
                    </button>
                  )}
                </div>
                {native && !runCapacity && (
                  <p className="mt-2 text-xs text-muted">This track has used its evaluation allowance. You can still browse saved results.</p>
                )}
                {!evalChipGood && (
                  <p className="mt-2 text-xs text-subtle">
                    Previews simulate scores without running your function or loading weights. Native runs require approved policies and available compute. See{" "}
                    <button type="button" onClick={() => setTab("queue")} className="underline hover:text-fg">
                      Queue &amp; import
                    </button>
                    .
                  </p>
                )}

                {/* Advanced options (conditions, custom episodes, seed) */}
                <details className="mt-4 rounded-xl border border-line bg-bg-sunk/60 px-4 py-3">
                  <summary className="cursor-pointer text-xs font-semibold text-fg">
                    Advanced options (scenes, custom episodes, seed)
                  </summary>
                  <div className="mt-3 flex flex-col gap-3">
                    {trackMeta.conditions.length > 1 && (
                      <div>
                        <span className="text-xs font-semibold text-subtle">Evaluation scenes</span>
                        <div className="mt-2 flex flex-wrap gap-2">
                          {trackMeta.conditions.map((cond) => {
                            const on = selectedConditions.includes(cond.id);
                            return (
                              <button
                                key={cond.id}
                                type="button"
                                title={cond.id}
                                aria-pressed={on}
                                onClick={() => toggleCondition(cond.id)}
                                className={`rounded-full border px-3 py-1 text-xs font-semibold transition-colors ${
                                  on
                                    ? "border-fg bg-surface-2 text-fg dark:border-accent"
                                    : "border-line-strong bg-transparent text-muted hover:text-fg"
                                }`}
                              >
                                {cond.label}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}
                    <div className="grid grid-cols-2 gap-3">
                      <label className="flex flex-col gap-1 text-xs">
                        <span className="font-semibold text-fg">Custom episodes</span>
                        <input
                          type="number"
                          min={2}
                          max={1024}
                          value={episodes}
                          onChange={(e) => setEpisodes(Number(e.target.value))}
                          className="w-full rounded-lg border border-line-strong bg-surface px-3 py-1.5 font-mono text-sm text-fg"
                        />
                      </label>
                      <label className="flex flex-col gap-1 text-xs">
                        <span className="font-semibold text-fg">Random seed</span>
                        <input
                          type="number"
                          value={seed}
                          onChange={(e) => setSeed(Number(e.target.value))}
                          className="w-full rounded-lg border border-line-strong bg-surface px-3 py-1.5 font-mono text-sm text-fg"
                        />
                      </label>
                    </div>
                  </div>
                </details>

              </>
            )}
          </form>

          {/* Recent series sidebar */}
          <div className="card flex min-w-0 flex-col p-5">
            <div className="flex items-center justify-between gap-2">
              <h3 className="h-display text-2xl">Recent series</h3>
              <button type="button" onClick={() => loadData(track)} className="text-xs font-semibold text-muted hover:text-fg">
                Refresh ↻
              </button>
            </div>
            {comparisons.length === 0 ? (
              <p className="mt-4 text-sm text-muted">
                No series recorded yet on {trackMeta.label}. Start a 1v1 series on the left or import offline eval JSON.
              </p>
            ) : (
              <ul className="mt-4 flex max-h-[29rem] flex-col gap-2.5 overflow-y-auto pr-0.5">
                {comparisons.slice(0, 12).map((c) => {
                  const isPreview = Boolean(c.modalCallId?.startsWith("sim-") || c.details?.simulated);
                  return (
                    <li key={c.id} className="min-w-0 border-t border-line py-3 text-sm">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0 leading-snug">
                          <div className="break-words font-semibold text-fg">{c.policyAName}</div>
                          <div className="break-words text-muted">
                            <span className="text-subtle">vs </span>
                            {c.policyBName}
                          </div>
                        </div>
                        <span
                          className={`chip shrink-0 !h-5 !text-[0.65rem] ${
                            c.status === "failed"
                              ? "!text-bad"
                              : c.status === "running" || c.status === "queued"
                                ? "!text-warn"
                                : isPreview
                                  ? "!text-muted"
                                  : "!text-good"
                          }`}
                        >
                          {c.status === "completed" ? (isPreview ? "Preview" : c.rated ? "Rated" : "Unrated") : c.status}
                        </span>
                      </div>
                      <div className="mt-2 font-mono text-[0.72rem] text-muted">
                        {c.status === "completed"
                          ? `${c.episodes} eps · ${c.winsA}W–${c.draws}D–${c.winsB}L · score ${((c.scoreA ?? 0) * 100).toFixed(1)}%`
                          : c.error
                            ? c.error.slice(0, 80)
                            : `${c.episodes} eps · ${runnerDisplayLabel(c.runner, c.modalCallId?.startsWith("sim-") ? "simulated" : undefined)}`}
                      </div>
                      <div className="mt-2 flex flex-wrap gap-3 text-xs text-cyan">
                        <button
                          type="button"
                          onClick={() => {
                            setPolicyA(c.policyAId);
                            setPolicyB(c.policyBId);
                            setTab("diff");
                          }}
                          className="font-sans text-[0.72rem] font-semibold text-accent-text hover:underline"
                        >
                          View head-to-head →
                        </button>
                        <ReplayLinks series={c}/>
                        <a href={`?track=${track}&a=${c.policyAId}&b=${c.policyBId}&series=${c.id}`}>{isPreview ? "Preview" : runnerDisplayLabel(c.runner)} · Details ↗</a>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>
      )}

      {/* TAB 2: HEAD-TO-HEAD DIFF */}
      {tab === "diff" && (
        <div className="flex min-w-0 flex-col gap-6">
          <div className="card grid grid-cols-[minmax(0,1fr)] gap-3 p-5 sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)_auto] sm:items-end">
            <label className="flex min-w-0 flex-col gap-1.5 text-sm">
              <span className="font-semibold text-fg">Policy A</span>
              <select
                value={policyA}
                onChange={(e) => setPolicyA(e.target.value)}
                className="w-full min-w-0 max-w-full truncate rounded-lg border border-line-strong bg-surface px-3 py-2 text-sm text-fg"
              >
                {policies.map((p) => (
                  <option key={p.id} value={p.id}>
                    {fmtPolLabel(p)}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              onClick={() => {
                const tmp = policyA;
                setPolicyA(policyB);
                setPolicyB(tmp);
              }}
              className="btn btn-ghost h-10 px-3 text-xs"
              title="Swap A and B"
            >
              ⇄
            </button>
            <label className="flex min-w-0 flex-col gap-1.5 text-sm">
              <span className="font-semibold text-fg">Policy B</span>
              <select
                value={policyB}
                onChange={(e) => setPolicyB(e.target.value)}
                className="w-full min-w-0 max-w-full truncate rounded-lg border border-line-strong bg-surface px-3 py-2 text-sm text-fg"
              >
                {policies.map((p) => (
                  <option key={p.id} value={p.id}>
                    {fmtPolLabel(p)}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              onClick={() => {
                setRunMode("pair");
                setTab("run");
              }}
              disabled={launching || !policyA || !policyB || policyA === policyB}
              className="btn btn-primary h-10 text-xs disabled:opacity-50"
            >
              Set up a series
            </button>
          </div>

          {loadingH2h ? (
            <div className="card p-8 text-center text-sm text-muted">Loading head-to-head record…</div>
          ) : !h2h ? (
            <div className="card p-8 text-center text-sm text-muted">Select two distinct policies above to compare them side by side.</div>
          ) : (
            <>
              <div className="grid grid-cols-[minmax(0,1fr)] gap-4 md:grid-cols-3">
                <div className="card min-w-0 p-5">
                  <p className="eyebrow">Policy A</p>
                  <h3 className="mt-1 break-words text-xl font-bold leading-snug text-red">{h2h.policyA?.name || policyA}</h3>
                  <p className="mt-2 font-mono text-2xl font-bold tabular">
                    {h2h.policyA ? `${h2h.policyA.elo} Elo` : "Unrated"}
                  </p>
                  {h2h.policyA && (
                    <p className="font-mono text-xs text-subtle">
                      95% CI: {h2h.policyA.lo}–{h2h.policyA.hi} · {h2h.policyA.games} eps
                    </p>
                  )}
                </div>

                <div className="card flex min-w-0 flex-col justify-center p-5 text-center">
                  <p className="eyebrow">{h2h.previewOnly ? "Unrated" : "Rated"} head-to-head meetings</p>
                  {h2h.direct.episodes > 0 ? (
                    <>
                      <p className="mt-1 font-mono text-2xl font-bold tabular">
                        {h2h.direct.winsA}W – {h2h.direct.draws}D – {h2h.direct.winsB}L
                      </p>
                      <p className="mt-1 break-words text-xs text-muted">
                        <strong className="text-fg">{h2h.policyA?.name || policyA}</strong> score share:{" "}
                        <strong className="font-mono text-fg">{((h2h.direct.scoreA ?? 0) * 100).toFixed(1)}%</strong> across{" "}
                        {h2h.direct.episodes.toLocaleString("en-US")} episodes
                      </p>
                      <div className="mt-3 flex h-2.5 overflow-hidden rounded-full bg-surface-3">
                        <div className="bg-red" style={{ width: `${Math.round((h2h.direct.scoreA ?? 0.5) * 100)}%` }} />
                        <div className="flex-1 bg-cyan" />
                      </div>
                      <div className="mt-2 flex justify-between font-mono text-[0.7rem] text-subtle">
                        <span>As red: {h2h.direct.asRed.score != null ? `${(h2h.direct.asRed.score * 100).toFixed(1)}%` : "—"}</span>
                        <span>As blue: {h2h.direct.asBlue.score != null ? `${(h2h.direct.asBlue.score * 100).toFixed(1)}%` : "—"}</span>
                      </div>
                    </>
                  ) : (
                    <p className="mt-2 text-sm text-muted">No direct meetings yet. Click “Run new series” above.</p>
                  )}
                  {h2h.eloDiff != null && (
                    <p className="mt-2.5 border-t border-line pt-2 font-mono text-[0.72rem] text-subtle">
                      Model prediction: Elo Δ {h2h.eloDiff > 0 ? `+${h2h.eloDiff}` : h2h.eloDiff} (expected{" "}
                      {Math.round((h2h.expectedWinProb ?? 0.5) * 100)}%)
                    </p>
                  )}
                </div>

                <div className="card min-w-0 p-5 md:text-right">
                  <p className="eyebrow">Policy B</p>
                  <h3 className="mt-1 break-words text-xl font-bold leading-snug text-cyan">{h2h.policyB?.name || policyB}</h3>
                  <p className="mt-2 font-mono text-2xl font-bold tabular">
                    {h2h.policyB ? `${h2h.policyB.elo} Elo` : "Unrated"}
                  </p>
                  {h2h.policyB && (
                    <p className="font-mono text-xs text-subtle">
                      95% CI: {h2h.policyB.lo}–{h2h.policyB.hi} · {h2h.policyB.games} eps
                    </p>
                  )}
                </div>
              </div>

              {h2h.byCondition.length > 0 && (
                <div className="card min-w-0 overflow-x-auto">
                  <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-line px-4 py-3">
                    <h3 className="h-display text-2xl">Breakdown by scene</h3>
                    <p className="text-xs text-subtle">
                      <span className="font-semibold text-red">A</span> = {h2h.policyA?.name || policyA} ·{" "}
                      <span className="font-semibold text-cyan">B</span> = {h2h.policyB?.name || policyB}
                    </p>
                  </div>
                  <table className="table-pitch w-full">
                    <thead>
                      <tr>
                        <th className="!pl-4">Scene</th>
                        <th className="text-right">Episodes</th>
                        <th className="text-right" title={h2h.policyA?.name || policyA}>A wins</th>
                        <th className="text-right">Draws</th>
                        <th className="text-right" title={h2h.policyB?.name || policyB}>B wins</th>
                        <th className="text-right !pr-4">A score</th>
                      </tr>
                    </thead>
                    <tbody>
                      {h2h.byCondition.map((row) => (
                        <tr key={row.condition}>
                          <td className="!pl-4 align-middle font-mono text-xs">{prettyCondition(row.condition)}</td>
                          <td className="align-middle text-right font-mono tabular">{row.games}</td>
                          <td className="align-middle text-right font-mono tabular text-good">{row.winsA}</td>
                          <td className="align-middle text-right font-mono tabular text-muted">{row.draws}</td>
                          <td className="align-middle text-right font-mono tabular text-bad">{row.winsB}</td>
                          <td className="align-middle text-right font-mono font-semibold tabular !pr-4">
                            {(row.scoreA * 100).toFixed(1)}%
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {h2h.recentMatches.length > 0 && (
                <div className="card overflow-x-auto">
                  <div className="border-b border-line px-4 py-3">
                    <h3 className="h-display text-2xl">Recent direct matches</h3>
                  </div>
                  <table className="table-pitch min-w-[480px] text-xs">
                    <thead>
                      <tr>
                        <th className="!pl-4">Scene</th>
                        <th>A side</th>
                        <th className="text-right">Score (A–B)</th>
                        <th className="text-right">Episodes</th>
                        <th className={`text-right ${hasReplays ? "" : "!pr-4"}`}>Seed</th>
                        {hasReplays && <th className="text-right !pr-4">Replay</th>}
                      </tr>
                    </thead>
                    <tbody>
                      {h2h.recentMatches.slice(0, 20).map((m) => (
                        <tr key={m.id}>
                          <td className="!pl-4 align-middle font-mono">{m.condition ? prettyCondition(m.condition) : "—"}
                            {!m.rated && <span className="ml-2 chip">Unrated</span>}
                          </td>
                          <td className="align-middle font-mono uppercase">{m.sideA}</td>
                          <td className="align-middle text-right font-mono font-semibold tabular">
                            {m.goalsA} – {m.goalsB}
                          </td>
                          <td className="align-middle text-right font-mono tabular">{m.weight}</td>
                          <td className={`align-middle text-right font-mono text-subtle ${hasReplays ? "" : "!pr-4"}`}>
                            {m.seed ?? "—"}
                          </td>
                          {hasReplays && (
                            <td className="align-middle text-right !pr-4">
                              {m.replayUrl ? (
                                <a href={m.replayUrl} className="font-semibold text-accent-text hover:underline">
                                  Watch →
                                </a>
                              ) : (
                                <span className="text-subtle">—</span>
                              )}
                            </td>
                          )}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* TAB 3: QUEUE & IMPORT */}
      {tab === "queue" && (
        <div className="flex min-w-0 flex-col gap-6">
          <form onSubmit={handleImportJson} className="card p-5">
            <p className="eyebrow">Cluster / offline sync</p>
            <h3 className="h-display mt-1 text-2xl">Import offline eval JSON</h3>
            <p className="mt-1.5 text-sm text-muted">
              Supports <code className="font-mono text-xs">eval_team.py</code>, Isaac Sim{" "}
              <code className="font-mono text-xs">xplay_*.json</code> cross-play logs, and GRF{" "}
              <code className="font-mono text-xs">attack_vs_defence.py</code> JSON outputs. Imported results update the Bradley–Terry Elo ladder immediately.
            </p>
            <div className="mt-4 flex flex-wrap items-center gap-3">
              <input
                type="file"
                accept=".json"
                onChange={(e) => setImportFile(e.target.files?.[0] || null)}
                className="text-xs text-muted file:mr-3 file:rounded-lg file:border-0 file:bg-surface-2 file:px-3 file:py-2 file:text-xs file:font-semibold file:text-fg"
              />
              <input type="password" autoComplete="off" aria-label="Operator key for rated imports" value={operatorKey} onChange={e=>setOperatorKey(e.target.value)} className="rounded-lg border border-line px-3 text-sm" placeholder="Operator key for rated imports" />
              <button type="submit" disabled={!importFile || importing} className="btn btn-primary h-9 text-xs disabled:opacity-50">
                {importing ? "Importing…" : "Import into leaderboard"}
              </button>
            </div>
          </form>

          <div className="card overflow-x-auto">
            <div className="flex items-center justify-between border-b border-line px-4 py-3">
              <h3 className="h-display text-2xl">Evaluation queue ({trackMeta.label})</h3>
              <button type="button" onClick={() => loadData(track)} className="btn btn-ghost h-8 px-3 text-xs">
                Refresh ↻
              </button>
            </div>
            <table className="table-pitch min-w-[540px] text-xs">
              <thead>
                <tr>
                  <th className="!pl-4">Series</th>
                  <th>Matchup</th>
                  <th>Evaluator</th>
                  <th>Status</th>
                  <th className="text-right">A W–D–L</th>
                  <th className="text-right !pr-4">A score</th>
                </tr>
              </thead>
              <tbody>
                {comparisons.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-6 text-center text-muted">
                      No comparison jobs yet.
                    </td>
                  </tr>
                ) : (
                  comparisons.map((c) => (
                    <tr key={c.id}>
                      <td className="!pl-4 align-middle font-mono text-subtle">{c.id}</td>
                      <td className="align-middle">
                        <div className="font-semibold text-fg">
                          {c.policyAName} <span className="text-subtle">vs</span> {c.policyBName}
                        </div>
                        <ReplayLinks series={c}/>
                        {c.error && <div className="mt-1 font-mono text-[0.7rem] text-bad">{c.error}</div>}
                        {c.logs && !c.error && <div className="mt-1 font-mono text-[0.7rem] text-subtle">{c.logs.split("\n").slice(-1)[0]}</div>}
                      </td>
                      <td className="align-middle font-mono">{runnerDisplayLabel(c.runner, c.modalCallId?.startsWith("sim-") ? "simulated" : undefined)}</td>
                      <td className="align-middle">
                        <span
                          className={`chip !h-5 !text-[0.65rem] ${
                            c.status === "completed"
                              ? "!text-good"
                              : c.status === "failed"
                                ? "!text-bad"
                                : "!text-warn"
                          }`}
                        >
                          {c.status}
                        </span>
                      </td>
                      <td className="align-middle text-right font-mono tabular">
                        {c.status === "completed" ? `${c.winsA}–${c.draws}–${c.winsB}` : `${c.episodes} eps`}
                      </td>
                      <td className="align-middle text-right font-mono font-semibold tabular !pr-4">
                        {c.scoreA != null ? `${(c.scoreA * 100).toFixed(1)}%` : "—"}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
