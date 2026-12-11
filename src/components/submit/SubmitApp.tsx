import { useEffect, useRef, useState } from "react";
import { COMPETITION_TRACKS, COMPETITION_TRACK_LIST, type CompetitionTrackId } from "../../lib/site";

interface HealthInfo {
  ok: boolean;
  railway?: boolean;
  modal?: { configured: boolean; reachable: boolean; mode?: "live" | "simulated"; error?: string };
  counts?: { policies: number; comparisons: number; matches: number };
}

interface SubmittedPolicy {
  id: string;
  track: CompetitionTrackId;
  name: string;
  authors: string[];
  policyFormat: string;
  controlArm: string | null;
  fileName: string | null;
  fileSize: number | null;
  fileSha256: string | null;
  externalUrl: string | null;
  validationStatus: string;
  validation: any;
}

const TRACK_DETAILS: Record<
  CompetitionTrackId,
  {
    formats: { value: string; label: string; hint: string }[];
    defaultFormat: string;
    placeholderName: string;
    checklist: string[];
    cliExt: string;
  }
> = {
  "puffer-grf": {
    formats: [
      { value: "entity", label: "Entity observation", hint: "ADR self-play entity encoder → 19 actions" },
      { value: "simple115", label: "Simple115 observation", hint: "115-float state vector → 19 actions" },
    ],
    defaultFormat: "entity",
    placeholderName: "e.g. ExampleLab-GRF-v1",
    checklist: [
      "Trained on llama887/puffer-football (Google Research Football 11v11)",
      "PyTorch checkpoint (.pt / .pth) loadable with load_frozen_policy",
      "Entity or simple115 observation → 19 discrete GRF actions",
      "Recurrent state resets cleanly on episode start",
      "Evaluated on Modal against built-in bots & submitted policies",
    ],
    cliExt: ".pt",
  },
  "puffer-ocean": {
    formats: [
      { value: "11v11", label: "Ocean 11v11", hint: "207-float obs → 22 discrete actions (steer + throttle)" },
    ],
    defaultFormat: "11v11",
    placeholderName: "e.g. ExampleLab-Ocean-v1",
    checklist: [
      "Built for PufferLib 5.0 ocean/soccer with PLAYERS_PER_SIDE 11",
      "Reads 207-float observation, outputs 22 discrete actions (3 values each)",
      "JS/ESM policy (.mjs/.js) runs deterministically right on the server",
      "Under 2 ms per tick on one CPU core, no network access",
      "Replays deterministically from match seeds",
    ],
    cliExt: ".mjs",
  },
  quadruped: {
    formats: [
      { value: "velocity", label: "Velocity control", hint: "78-float obs → 12 joint velocity targets (6 rad/s)" },
      { value: "position", label: "Position control", hint: "78-float obs → 12 PD joint targets (Kp 25)" },
    ],
    defaultFormat: "velocity",
    placeholderName: "e.g. ExampleLab-Go2-56k",
    checklist: [
      "Unitree Go2 2v2 RSL-RL checkpoint (model_iteration_*.pt)",
      "Safe to load via torch.load(..., weights_only=True)",
      "Shared MLP actor mapping 78-float body-frame obs → 12 joint targets at 50 Hz",
      "Includes adr_state for ADR evaluation conditions",
      "Or import offline Isaac Sim eval_team.py / xplay JSON on /compare/",
    ],
    cliExt: ".pt",
  },
};

const STARTER_JS_POLICY = `// Starter Ocean 2D 11v11 policy
// obs: Float32Array(207) | out: Int8Array(22) pairs of [steer, throttle] in {-1, 0, 1}
export default function act(obs, out) {
  const N = 11;
  const relOffset = 9 + 6 * 2 * N; // 141
  for (let i = 0; i < N; i++) {
    const base = relOffset + i * 6;
    const ballFwd = obs[base];
    const ballLeft = obs[base + 1];
    const goalLeft = obs[base + 4];
    const steerTarget = i === 0 ? ballLeft : (Math.abs(ballFwd) < 0.08 ? goalLeft : ballLeft);
    out[2 * i] = steerTarget > 0.015 ? 1 : steerTarget < -0.015 ? -1 : 0;
    out[2 * i + 1] = ballFwd > -0.15 ? 1 : 0;
  }
}
`;

export default function SubmitApp() {
  const [track, setTrack] = useState<CompetitionTrackId>("puffer-ocean");
  const [sourceMode, setSourceMode] = useState<"file" | "url">("file");
  const [name, setName] = useState("");
  const [authors, setAuthors] = useState("");
  const [email, setEmail] = useState("");
  const [controlArm, setControlArm] = useState("11v11");
  const [repoUrl, setRepoUrl] = useState("");
  const [description, setDescription] = useState("");
  const [externalUrl, setExternalUrl] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [autoEval, setAutoEval] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ policy: SubmittedPolicy; comparisons: any[] } | null>(null);
  const [health, setHealth] = useState<HealthInfo | null>(null);
  const [origin, setOrigin] = useState("https://open-pitch-production.up.railway.app");
  const fileInputRef = useRef<HTMLInputElement>(null);

  const trackMeta = COMPETITION_TRACKS[track];
  const detail = TRACK_DETAILS[track];

  useEffect(() => {
    setOrigin(window.location.origin);
    const params = new URLSearchParams(window.location.search);
    const qTrack = params.get("track") as CompetitionTrackId | null;
    if (qTrack && qTrack in COMPETITION_TRACKS) {
      setTrack(qTrack);
      setControlArm(TRACK_DETAILS[qTrack].defaultFormat);
    }
    fetch("/api/health")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => setHealth(d))
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!result?.comparisons?.some((c) => c.status === "running" || c.status === "queued")) return;
    const ids = new Set(result.comparisons.map((c) => c.id));
    const timer = setInterval(async () => {
      try {
        const res = await fetch(`/api/comparisons?track=${result.policy.track}&limit=30`);
        if (!res.ok) return;
        const data = await res.json();
        const updated = (data.comparisons || []).filter((c: any) => ids.has(c.id));
        if (updated.length > 0) {
          setResult((prev) => (prev ? { ...prev, comparisons: updated } : prev));
        }
      } catch {}
    }, 1200);
    return () => clearInterval(timer);
  }, [result]);

  useEffect(() => {
    window.dispatchEvent(new CustomEvent("openpitch:track", { detail: track }));
  }, [track]);

  const handleTrackChange = (next: CompetitionTrackId) => {
    setTrack(next);
    setControlArm(TRACK_DETAILS[next].defaultFormat);
    setError(null);
  };

  const downloadStarter = () => {
    const blob = new Blob([STARTER_JS_POLICY], { type: "application/javascript" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "starter_policy_11v11.mjs";
    a.click();
    URL.revokeObjectURL(url);
  };

  const fillDemoSubmission = () => {
    const suffix = Math.floor(100 + Math.random() * 900);
    setSourceMode("file");
    setAuthors("Example Lab");
    if (track === "puffer-grf") {
      setName(`Demo-GRF-${suffix}`);
      setControlArm("entity");
      setDescription("Sample GRF policy submission for testing the upload and comparison flow.");
      setFile(new File([`OPEN_PITCH_DEMO_GRF_CKPT_${suffix}`], `demo_grf_${suffix}.pt`, { type: "application/octet-stream" }));
    } else if (track === "quadruped") {
      setName(`Demo-Go2-${suffix}`);
      setControlArm("velocity");
      setDescription("Sample Go2 2v2 velocity checkpoint for testing submission validation.");
      setFile(new File([`OPEN_PITCH_DEMO_GO2_CKPT_${suffix}`], `model_iteration_${suffix}00.pt`, { type: "application/octet-stream" }));
    } else {
      setName(`Demo-Ocean-${suffix}`);
      setControlArm("11v11");
      setDescription("Starter 11v11 scripted policy (runs on the real deterministic Ocean engine).");
      setFile(new File([STARTER_JS_POLICY], `demo_ocean_${suffix}.mjs`, { type: "application/javascript" }));
    }
    setAutoEval(true);
    setError(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setResult(null);

    if (!name.trim()) {
      setError("Enter a policy name.");
      return;
    }
    if (sourceMode === "file" && !file) {
      setError("Select a checkpoint file to upload, or switch to Direct URL.");
      return;
    }
    if (sourceMode === "url" && !externalUrl.trim()) {
      setError("Paste a direct http(s) URL to your checkpoint.");
      return;
    }

    setSubmitting(true);
    try {
      let res: Response;
      if (sourceMode === "file" && file) {
        const fd = new FormData();
        fd.append("track", track);
        fd.append("name", name.trim());
        fd.append("authors", authors.trim());
        if (email.trim()) fd.append("email", email.trim());
        if (controlArm) fd.append("controlArm", controlArm);
        if (repoUrl.trim()) fd.append("repoUrl", repoUrl.trim());
        if (description.trim()) fd.append("description", description.trim());
        fd.append("autoEval", String(autoEval));
        fd.append("file", file);
        res = await fetch("/api/policies", { method: "POST", body: fd });
      } else {
        res = await fetch("/api/policies", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            track,
            name: name.trim(),
            authors: authors.trim(),
            email: email.trim() || undefined,
            controlArm,
            repoUrl: repoUrl.trim() || undefined,
            description: description.trim() || undefined,
            externalUrl: externalUrl.trim(),
            autoEval,
          }),
        });
      }

      const data = await res.json();
      if (!res.ok) {
        setError(data.error || `Submission failed (HTTP ${res.status})`);
      } else {
        setResult(data);
        setName("");
        setFile(null);
        setExternalUrl("");
        if (fileInputRef.current) fileInputRef.current.value = "";
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Network error submitting policy");
    } finally {
      setSubmitting(false);
    }
  };

  const curlSnippet = `curl -X POST "${origin}/api/policies" \\
  -F "track=${track}" \\
  -F "name=MyTeam-v1" \\
  -F "authors=Your Lab" \\
  -F "controlArm=${controlArm}" \\
  -F "autoEval=true" \\
  -F "file=@./checkpoint${detail.cliExt}"`;

  const evalBadgeText =
    track === "puffer-ocean"
      ? "Deterministic engine ready"
      : health?.modal?.mode === "live" && health?.modal?.reachable
        ? "Cloud eval ready"
        : "Preview runner (local)";

  const evalBadgeGood = track === "puffer-ocean" || (health?.modal?.mode === "live" && health?.modal?.reachable);

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-8 lg:grid-cols-[minmax(0,1fr)_20rem]">
      <div className="flex min-w-0 flex-col gap-5">
        {/* Compact 3-track picker */}
        <div className="grid grid-cols-[minmax(0,1fr)] gap-2.5 sm:grid-cols-3" role="radiogroup" aria-label="Competition track">
          {COMPETITION_TRACK_LIST.map((id) => {
            const t = COMPETITION_TRACKS[id];
            const active = id === track;
            return (
              <button
                key={id}
                type="button"
                role="radio"
                aria-checked={active}
                onClick={() => handleTrackChange(id)}
                className={`card flex flex-col p-3.5 text-left transition-colors ${
                  active
                    ? "!border-fg bg-accent/12 ring-2 ring-accent/60 dark:!border-accent dark:bg-accent/10"
                    : "hover:border-line-strong"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-semibold text-fg">{t.label}</span>
                  <span
                    className={`grid h-5 w-5 shrink-0 place-items-center rounded-full border text-[0.7rem] font-bold ${
                      active
                        ? "border-fg bg-accent text-accent-ink dark:border-accent"
                        : "border-line-strong text-transparent"
                    }`}
                    aria-hidden="true"
                  >
                    ✓
                  </span>
                </div>
                <span className="mt-1 text-xs text-muted">{t.fullName}</span>
              </button>
            );
          })}
        </div>

        {/* Streamlined <30s upload form */}
        <form onSubmit={handleSubmit} className="card min-w-0 p-5 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line pb-4">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <p className="eyebrow">{trackMeta.family}</p>
                <span className={`chip !h-5 !text-[0.65rem] ${evalBadgeGood ? "!text-good" : "!text-warn"}`}>
                  <span className={`h-1.5 w-1.5 rounded-full ${evalBadgeGood ? "bg-good" : "bg-warn"}`} />
                  {evalBadgeText}
                </span>
              </div>
              <h2 className="h-display mt-1.5 text-3xl">{trackMeta.fullName}</h2>
            </div>
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={fillDemoSubmission} className="btn btn-ghost h-8 px-3 text-xs">
                Fill demo
              </button>
              {track === "puffer-ocean" && (
                <button type="button" onClick={downloadStarter} className="btn btn-ghost h-8 px-3 text-xs">
                  Starter .mjs
                </button>
              )}
            </div>
          </div>

          <p className="mt-3 text-sm leading-relaxed text-muted">{trackMeta.shortDesc}</p>

          {/* Essential fields first */}
          <div className="mt-5 grid grid-cols-[minmax(0,1fr)] gap-4 sm:grid-cols-2">
            <label className="flex min-w-0 flex-col gap-1.5 text-sm">
              <span className="font-semibold text-fg">Policy name *</span>
              <input
                type="text"
                required
                maxLength={80}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={detail.placeholderName}
                className="w-full min-w-0 rounded-lg border border-line-strong bg-surface px-3 py-2 text-sm text-fg placeholder:text-muted/70"
              />
            </label>

            <label className="flex min-w-0 flex-col gap-1.5 text-sm">
              <span className="font-semibold text-fg">Observation &amp; action format</span>
              <select
                value={controlArm}
                onChange={(e) => setControlArm(e.target.value)}
                className="w-full min-w-0 rounded-lg border border-line-strong bg-surface px-3 py-2 text-sm text-fg"
              >
                {detail.formats.map((f) => (
                  <option key={f.value} value={f.value}>
                    {f.label}
                  </option>
                ))}
              </select>
              <span className="text-xs text-subtle">
                {detail.formats.find((f) => f.value === controlArm)?.hint}
              </span>
            </label>
          </div>

          {/* Checkpoint file or URL */}
          <div className="mt-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-sm font-semibold text-fg">Checkpoint artifact *</span>
              <div className="seg" role="group" aria-label="Artifact source">
                <button type="button" aria-pressed={sourceMode === "file"} onClick={() => setSourceMode("file")}>
                  Upload file
                </button>
                <button type="button" aria-pressed={sourceMode === "url"} onClick={() => setSourceMode("url")}>
                  Direct URL
                </button>
              </div>
            </div>

            {sourceMode === "file" ? (
              <label className="mt-2.5 flex cursor-pointer flex-col items-center justify-center rounded-xl border border-dashed border-line-strong bg-bg-sunk px-5 py-6 text-center transition-colors hover:border-fg/60 hover:bg-surface-2">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept={trackMeta.accept}
                  onChange={(e) => setFile(e.target.files?.[0] || null)}
                  className="sr-only"
                />
                <svg
                  className="h-6 w-6 text-muted"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.75"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                  <polyline points="17 8 12 3 7 8" />
                  <line x1="12" y1="3" x2="12" y2="15" />
                </svg>
                {file ? (
                  <>
                    <span className="mt-2 font-mono text-sm font-semibold text-fg">{file.name}</span>
                    <span className="mt-0.5 text-xs text-good">
                      {file.size >= 1024 * 1024
                        ? `${(file.size / (1024 * 1024)).toFixed(2)} MB`
                        : `${(file.size / 1024).toFixed(1)} KB`}{" "}
                      selected · click to change
                    </span>
                  </>
                ) : (
                  <>
                    <span className="mt-2 text-sm font-semibold text-fg">Drop checkpoint or click to browse</span>
                    <span className="mt-1 text-xs text-subtle">
                      {track === "puffer-ocean" ? (
                        <>
                          Runs immediately: <code className="font-mono text-fg">.mjs, .js</code> · Queued batch eval:{" "}
                          <code className="font-mono">.onnx, .pt, .bin</code> (up to 250 MB)
                        </>
                      ) : (
                        <>
                          Accepted: <code className="font-mono">{trackMeta.accept}</code> · up to 250 MB
                        </>
                      )}
                    </span>
                  </>
                )}
              </label>
            ) : (
              <div className="mt-2.5">
                <input
                  type="url"
                  value={externalUrl}
                  onChange={(e) => setExternalUrl(e.target.value)}
                  placeholder="https://huggingface.co/.../resolve/main/model_iteration_56000.pt"
                  className="w-full min-w-0 rounded-lg border border-line-strong bg-surface px-3 py-2.5 font-mono text-sm text-fg placeholder:text-muted/70"
                />
                <p className="mt-1.5 text-xs text-subtle">
                  Public download link (Hugging Face, GitHub Release, or S3).
                </p>
              </div>
            )}
          </div>

          <label className="mt-4 flex cursor-pointer items-start gap-2.5 text-sm">
            <input
              type="checkbox"
              checked={autoEval}
              onChange={(e) => setAutoEval(e.target.checked)}
              className="mt-1 h-4 w-4 accent-[var(--accent)]"
            />
            <span className="text-muted">
              {evalBadgeGood ? (
                <>
                  <strong className="font-semibold text-fg">Run placement matches right away</strong> against baseline opponents so this policy gets rated immediately.
                </>
              ) : (
                <>
                  <strong className="font-semibold text-fg">Queue an unrated preview check</strong> after upload — official Elo ratings update on the next Modal or imported eval round.
                </>
              )}
            </span>
          </label>

          {/* Optional metadata tucked cleanly out of the way */}
          <details className="mt-4 rounded-xl border border-line bg-bg-sunk/60 px-4 py-3">
            <summary className="cursor-pointer text-sm font-semibold text-fg">
              Optional metadata (authors, repository, notes)
            </summary>
            <div className="mt-3 grid grid-cols-[minmax(0,1fr)] gap-3 sm:grid-cols-2">
              <label className="flex min-w-0 flex-col gap-1 text-xs">
                <span className="font-semibold text-fg">Authors</span>
                <input
                  type="text"
                  value={authors}
                  onChange={(e) => setAuthors(e.target.value)}
                  placeholder="e.g. Jane Doe, Example Lab"
                  className="w-full min-w-0 rounded-lg border border-line-strong bg-surface px-3 py-2 text-sm text-fg placeholder:text-muted/70"
                />
              </label>
              <label className="flex min-w-0 flex-col gap-1 text-xs">
                <span className="font-semibold text-fg">Contact email</span>
                <input
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@example.edu"
                  className="w-full min-w-0 rounded-lg border border-line-strong bg-surface px-3 py-2 text-sm text-fg placeholder:text-muted/70"
                />
              </label>
              <label className="flex min-w-0 flex-col gap-1 text-xs">
                <span className="font-semibold text-fg">Code or paper URL</span>
                <input
                  type="url"
                  value={repoUrl}
                  onChange={(e) => setRepoUrl(e.target.value)}
                  placeholder="https://github.com/..."
                  className="w-full min-w-0 rounded-lg border border-line-strong bg-surface px-3 py-2 text-sm text-fg placeholder:text-muted/70"
                />
              </label>
              <label className="flex min-w-0 flex-col gap-1 text-xs">
                <span className="font-semibold text-fg">Training notes</span>
                <input
                  type="text"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="e.g. PPO self-play, 500M steps"
                  className="w-full min-w-0 rounded-lg border border-line-strong bg-surface px-3 py-2 text-sm text-fg placeholder:text-muted/70"
                />
              </label>
            </div>
          </details>

          {error && (
            <div className="mt-4 rounded-xl border border-bad/40 bg-bad/10 px-4 py-3 text-sm text-bad">
              {error}
            </div>
          )}

          <div className="mt-5 flex flex-col gap-2.5 sm:flex-row sm:items-center">
            <button type="submit" disabled={submitting} className="btn btn-primary h-11 px-6 disabled:opacity-60">
              {submitting ? "Uploading & validating…" : "Submit a policy"}
            </button>
            <a href={`/compare/?track=${track}`} className="btn btn-ghost h-11">
              Compare policies →
            </a>
          </div>
        </form>

        {/* Submission confirmation */}
        {result && (
          <div className="card border-good/40 bg-good/5 p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="eyebrow text-good">Submitted</p>
                <h3 className="h-display mt-1 text-2xl">{result.policy.name}</h3>
              </div>
              <span className="chip font-mono">{result.policy.id}</span>
            </div>
            <div className="mt-3 grid gap-2 text-xs text-muted sm:grid-cols-3">
              <div>
                <span className="text-subtle">Validation:</span>{" "}
                <strong className="uppercase text-fg">{result.policy.validationStatus}</strong>
              </div>
              <div>
                <span className="text-subtle">Format:</span>{" "}
                <code className="font-mono text-fg">{result.policy.policyFormat}</code>
              </div>
              {result.policy.fileSha256 && (
                <div className="truncate">
                  <span className="text-subtle">SHA-256:</span>{" "}
                  <code className="font-mono text-fg">{result.policy.fileSha256.slice(0, 16)}…</code>
                </div>
              )}
            </div>
            {result.policy.validation?.message && (
              <p className="mt-2 font-mono text-xs text-fg">{result.policy.validation.message}</p>
            )}
            {result.comparisons.length > 0 && (
              <div className="mt-4 border-t border-line pt-3">
                <p className="text-xs font-semibold text-fg">
                  Placement series ({result.comparisons.length}):
                </p>
                <ul className="mt-2 flex flex-col gap-1.5 text-xs">
                  {result.comparisons.map((cm) => (
                    <li key={cm.id} className="flex flex-col gap-1 rounded-lg bg-surface px-3 py-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-mono font-semibold text-fg">
                          {cm.policyAName || cm.policyAId} vs {cm.policyBName || cm.policyBId}
                        </span>
                        <span
                          className={`font-mono ${
                            cm.status === "completed"
                              ? "text-good"
                              : cm.status === "failed"
                                ? "text-bad"
                                : "text-warn animate-pulse"
                          }`}
                        >
                          {cm.status === "completed"
                            ? `${cm.winsA}W–${cm.draws}D–${cm.winsB}L (${Math.round((cm.scoreA ?? 0) * 100)}%)`
                            : cm.status === "failed"
                              ? `failed: ${cm.error}`
                              : `running (${cm.runner})…`}
                        </span>
                      </div>
                      {cm.status === "running" && cm.logs && (
                        <p className="truncate font-mono text-[0.7rem] text-subtle">
                          {String(cm.logs).split("\n").slice(-1)[0]}
                        </p>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <div className="mt-4 flex flex-wrap gap-2.5">
              <a
                href={`/compare/?track=${result.policy.track}&a=${encodeURIComponent(result.policy.id)}&tab=diff`}
                className="btn btn-primary h-9 text-xs"
              >
                View head-to-head →
              </a>
              <a href="/leaderboard/" className="btn btn-ghost h-9 text-xs">
                View leaderboard
              </a>
            </div>
          </div>
        )}

        {/* CLI upload snippet */}
        <details className="card p-5">
          <summary className="cursor-pointer text-sm font-semibold text-fg">
            Submit from a terminal or cluster node (curl)
          </summary>
          <p className="mt-2 text-xs text-muted">
            Upload a checkpoint directly from your training cluster without downloading it locally:
          </p>
          <pre className="codeblock mt-3 text-xs" tabIndex={0}>
            {curlSnippet}
          </pre>
        </details>
      </div>

      {/* Track-aware checklist sidebar (moves cleanly above steps on mobile via natural order) */}
      <aside className="flex min-w-0 flex-col gap-4 lg:sticky lg:top-20 lg:self-start">
        <div className="card p-5">
          <p className="eyebrow">Checklist · {trackMeta.label}</p>
          <ul className="mt-3 flex flex-col gap-2.5 text-sm">
            {detail.checklist.map((item) => (
              <li key={item} className="flex gap-2.5">
                <span className="mt-1 h-2 w-2 shrink-0 rounded-full bg-accent" aria-hidden="true" />
                <span className="text-muted">{item}</span>
              </li>
            ))}
          </ul>
          <p className="mt-4 border-t border-line pt-3 font-mono text-xs text-subtle">{trackMeta.engineNote}</p>
        </div>

        <div className="card p-5 text-sm">
          <p className="eyebrow">Need offline sync?</p>
          <p className="mt-2 text-xs leading-relaxed text-muted">
            Already ran <code className="font-mono">eval_team.py</code>, <code className="font-mono">xplay</code>, or{" "}
            <code className="font-mono">attack_vs_defence.py</code> on a GPU cluster? Upload the JSON directly on the{" "}
            <a href={`/compare/?track=${track}&tab=queue`} className="font-semibold text-fg underline">
              Queue &amp; import tab
            </a>
            .
          </p>
        </div>
      </aside>
    </div>
  );
}
