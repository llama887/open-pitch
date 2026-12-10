import { useEffect, useRef, useState } from "react";

type TrackId = "puffer-grf" | "puffer-ocean" | "quadruped";

interface HealthInfo {
  ok: boolean;
  railway?: boolean;
  modal?: { configured: boolean; reachable: boolean; mode?: "live" | "simulated"; error?: string };
  counts?: { policies: number; comparisons: number; matches: number };
}

interface SubmittedPolicy {
  id: string;
  track: TrackId;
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

const TRACK_OPTIONS: {
  id: TrackId;
  label: string;
  badge: string;
  desc: string;
  accept: string;
  controlOptions: { value: string; label: string }[];
  defaultControl: string;
}[] = [
  {
    id: "puffer-grf",
    label: "PufferFootball · GRF 11v11",
    badge: "Google Research Football",
    desc: "PyTorch policy snapshot (.pt) from llama887/puffer-football (simple115 or entity obs). Evaluated on Modal against built-in bots & submitted policies.",
    accept: ".pt,.pth,.onnx",
    controlOptions: [
      { value: "entity", label: "Entity observation (ADR self-play)" },
      { value: "simple115", label: "Simple115 observation" },
    ],
    defaultControl: "entity",
  },
  {
    id: "puffer-ocean",
    label: "PufferFootball · Ocean 2D",
    badge: "Instant Runner",
    desc: "PufferLib Ocean soccer.h 11v11 (207 floats -> 22 actions). Upload a JS policy (.mjs/.js) for instant head-to-head matches, or an ONNX/PufferLib checkpoint.",
    accept: ".mjs,.js,.onnx,.pt,.bin",
    controlOptions: [{ value: "11v11", label: "11v11 full sides (207 obs -> 22 acts)" }],
    defaultControl: "11v11",
  },
  {
    id: "quadruped",
    label: "Quadruped Soccer · Go2 2v2",
    badge: "Isaac Sim / Modal GPU",
    desc: "Unitree Go2 2v2 RSL-RL checkpoint (model_iteration_*.pt, 78-float obs -> 12 joint targets). Validated with weights_only=True.",
    accept: ".pt,.pth",
    controlOptions: [
      { value: "position", label: "Position control (PD, Kp 25)" },
      { value: "velocity", label: "Velocity control (6 rad/s)" },
    ],
    defaultControl: "position",
  },
];

const STARTER_JS_POLICY = `// Starter PufferFootball Ocean 2D 11v11 policy
// obs: Float32Array(207) [ball(4), meta(5), 11 teammates(66), 11 opponents(66), 11 player-relative features(66)]
// out: Int8Array(22) pairs of [steer, throttle] in {-1, 0, 1}
export default function act(obs, out) {
  const N = 11;
  const relOffset = 9 + 6 * 2 * N; // 141
  for (let i = 0; i < N; i++) {
    const base = relOffset + i * 6;
    const ballFwd = obs[base];     // ball along heading
    const ballLeft = obs[base + 1]; // ball perpendicular to heading
    const goalFwd = obs[base + 3];
    const goalLeft = obs[base + 4];
    // Keeper (player 0) shades toward ball y; outfielders chase ball & drive toward goal
    const steerTarget = i === 0 ? ballLeft : (Math.abs(ballFwd) < 0.08 ? goalLeft : ballLeft);
    out[2 * i] = steerTarget > 0.015 ? 1 : steerTarget < -0.015 ? -1 : 0;
    out[2 * i + 1] = ballFwd > -0.15 ? 1 : 0;
  }
}
`;

export default function SubmitApp() {
  const [track, setTrack] = useState<TrackId>("puffer-grf");
  const [sourceMode, setSourceMode] = useState<"file" | "url">("file");
  const [name, setName] = useState("");
  const [authors, setAuthors] = useState("");
  const [email, setEmail] = useState("");
  const [controlArm, setControlArm] = useState("entity");
  const [repoUrl, setRepoUrl] = useState("");
  const [description, setDescription] = useState("");
  const [externalUrl, setExternalUrl] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [autoEval, setAutoEval] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ policy: SubmittedPolicy; comparisons: any[] } | null>(null);
  const [health, setHealth] = useState<HealthInfo | null>(null);
  const [origin, setOrigin] = useState("https://your-site.up.railway.app");
  const fileInputRef = useRef<HTMLInputElement>(null);

  const trackMeta = TRACK_OPTIONS.find((t) => t.id === track)!;

  useEffect(() => {
    setOrigin(window.location.origin);
    const params = new URLSearchParams(window.location.search);
    const qTrack = params.get("track") as TrackId | null;
    if (qTrack && TRACK_OPTIONS.some((t) => t.id === qTrack)) {
      setTrack(qTrack);
      setControlArm(TRACK_OPTIONS.find((t) => t.id === qTrack)!.defaultControl);
    }
    fetch("/api/health")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => setHealth(d))
      .catch(() => {});
  }, []);

  // Live-poll any running placement comparisons in the confirmation card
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

  const fillDemoSubmission = () => {
    const suffix = Math.floor(100 + Math.random() * 900);
    setSourceMode("file");
    if (track === "puffer-grf") {
      setName(`NYU-GRF-Challenger-${suffix}`);
      setAuthors("Franklin Yiu, Eugene Vinitsky");
      setControlArm("entity");
      setDescription("Recurrent PPO self-play with ADR + KL regularization, 500M steps");
      const dummy = new File([`OPEN_PITCH_DEMO_GRF_CKPT_${suffix}`], `grf_challenger_${suffix}.pt`, {
        type: "application/octet-stream",
      });
      setFile(dummy);
    } else if (track === "quadruped") {
      setName(`Go2-Kickers-${suffix}`);
      setAuthors("NYU CREI Robotics");
      setControlArm("velocity");
      setDescription("Unitree Go2 2v2 velocity-control policy, 24k iters, low-contact reward");
      const dummy = new File([`OPEN_PITCH_DEMO_GO2_CKPT_${suffix}`], `model_iteration_${suffix}00.pt`, {
        type: "application/octet-stream",
      });
      setFile(dummy);
    } else {
      setName(`Ocean-Blitz-${suffix}`);
      setAuthors("Open Pitch Demo");
      setControlArm("11v11");
      setDescription("Custom 11v11 Ocean 2D scripted policy (real deterministic runner)");
      const demoJs = new File([STARTER_JS_POLICY], `ocean_blitz_${suffix}.mjs`, {
        type: "application/javascript",
      });
      setFile(demoJs);
    }
    setAutoEval(true);
    setError(null);
  };

  const handleTrackChange = (next: TrackId) => {
    setTrack(next);
    setControlArm(TRACK_OPTIONS.find((t) => t.id === next)!.defaultControl);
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

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setResult(null);

    if (!name.trim()) {
      setError("Please enter a team or policy name.");
      return;
    }
    if (sourceMode === "file" && !file) {
      setError("Please select a policy checkpoint file to upload, or switch to Direct URL.");
      return;
    }
    if (sourceMode === "url" && !externalUrl.trim()) {
      setError("Please paste a direct http(s) URL to your checkpoint.");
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
  -F "authors=Your Name" \\
  -F "controlArm=${controlArm}" \\
  -F "autoEval=true" \\
  -F "file=@./model_checkpoint${track === "puffer-ocean" ? ".mjs" : ".pt"}"`;

  return (
    <div className="flex flex-col gap-6">
      {/* Live status bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-surface px-4 py-3 text-xs">
        <div className="flex flex-wrap items-center gap-3">
          <span className="inline-flex items-center gap-1.5 font-semibold text-fg">
            <span className={`h-2 w-2 rounded-full ${health?.ok ? "bg-good" : "bg-warn"}`} />
            Submission API {health?.ok ? "Online" : "Checking..."}
          </span>
          <span className="text-subtle">·</span>
          <span className="inline-flex items-center gap-1.5 text-muted">
            <span
              className={`h-2 w-2 rounded-full ${
                health?.modal?.reachable ? "bg-good" : health?.modal?.configured ? "bg-warn" : "bg-subtle"
              }`}
            />
            Modal Worker:{" "}
            {health?.modal?.reachable
              ? health.modal.mode === "simulated"
                ? "Online (Simulated Black-Box)"
                : "Connected (Live Modal)"
              : health?.modal?.configured
                ? `Configured (${health.modal.error || "waking"})`
                : "Local Ocean runner active"}
          </span>
        </div>
        {health?.counts && (
          <span className="font-mono text-subtle tabular">
            {health.counts.policies} policies · {health.counts.comparisons} comparisons
          </span>
        )}
      </div>

      {/* Track selector cards */}
      <div className="grid gap-3 md:grid-cols-3">
        {TRACK_OPTIONS.map((t) => {
          const active = t.id === track;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => handleTrackChange(t.id)}
              className={`card flex flex-col p-4 text-left transition-colors ${
                active ? "!border-accent ring-1 ring-accent/40" : "hover:border-line-strong"
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-sm text-fg">{t.label}</span>
              </div>
              <span className="chip mt-2 self-start !text-[0.65rem]">{t.badge}</span>
              <p className="mt-2.5 text-xs leading-relaxed text-muted">{t.desc}</p>
            </button>
          );
        })}
      </div>

      {/* Main upload form */}
      <form onSubmit={handleSubmit} className="card p-6">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line pb-4">
          <div>
            <p className="eyebrow">Direct Intake</p>
            <h2 className="h-display mt-1 text-3xl">Upload Policy — {trackMeta.label}</h2>
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={fillDemoSubmission} className="btn btn-ghost h-9 text-xs">
              Fill demo policy
            </button>
            {track === "puffer-ocean" && (
              <button type="button" onClick={downloadStarter} className="btn btn-ghost h-9 text-xs">
                Download starter .mjs
              </button>
            )}
          </div>
        </div>

        <div className="mt-5 grid gap-4 sm:grid-cols-2">
          <label className="flex flex-col gap-1.5 text-sm">
            <span className="font-semibold text-fg">Team / Policy Name *</span>
            <input
              type="text"
              required
              maxLength={80}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={track === "quadruped" ? "e.g. Go2-ADR-it24000" : "e.g. NYU-Striker-v3"}
              className="rounded-lg border border-line-strong bg-bg-sunk px-3 py-2 text-sm text-fg placeholder:text-subtle"
            />
          </label>

          <label className="flex flex-col gap-1.5 text-sm">
            <span className="font-semibold text-fg">Authors</span>
            <input
              type="text"
              value={authors}
              onChange={(e) => setAuthors(e.target.value)}
              placeholder="e.g. Franklin Yiu, NYU CREI"
              className="rounded-lg border border-line-strong bg-bg-sunk px-3 py-2 text-sm text-fg placeholder:text-subtle"
            />
          </label>

          <label className="flex flex-col gap-1.5 text-sm">
            <span className="font-semibold text-fg">Control Arm / Obs Spec</span>
            <select
              value={controlArm}
              onChange={(e) => setControlArm(e.target.value)}
              className="rounded-lg border border-line-strong bg-bg-sunk px-3 py-2 text-sm text-fg"
            >
              {trackMeta.controlOptions.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>

          <label className="flex flex-col gap-1.5 text-sm">
            <span className="font-semibold text-fg">Code / Paper URL (optional)</span>
            <input
              type="url"
              value={repoUrl}
              onChange={(e) => setRepoUrl(e.target.value)}
              placeholder="https://github.com/..."
              className="rounded-lg border border-line-strong bg-bg-sunk px-3 py-2 text-sm text-fg placeholder:text-subtle"
            />
          </label>
        </div>

        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <label className="flex flex-col gap-1.5 text-sm">
            <span className="font-semibold text-fg">Contact Email (optional)</span>
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@university.edu"
              className="rounded-lg border border-line-strong bg-bg-sunk px-3 py-2 text-sm text-fg placeholder:text-subtle"
            />
          </label>

          <label className="flex flex-col gap-1.5 text-sm">
            <span className="font-semibold text-fg">Training Notes / Hyperparams</span>
            <input
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="e.g. PPO self-play, 500M steps, KL=0.01"
              className="rounded-lg border border-line-strong bg-bg-sunk px-3 py-2 text-sm text-fg placeholder:text-subtle"
            />
          </label>
        </div>

        {/* File vs URL toggle */}
        <div className="mt-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-sm font-semibold text-fg">Policy Checkpoint *</span>
            <div className="seg" role="group" aria-label="Checkpoint source">
              <button
                type="button"
                aria-pressed={sourceMode === "file"}
                onClick={() => setSourceMode("file")}
              >
                Upload File
              </button>
              <button
                type="button"
                aria-pressed={sourceMode === "url"}
                onClick={() => setSourceMode("url")}
              >
                Direct URL (HF / GitHub)
              </button>
            </div>
          </div>

          {sourceMode === "file" ? (
            <div className="mt-2.5 flex flex-col items-center justify-center rounded-xl border border-dashed border-line-strong bg-bg-sunk p-6 text-center">
              <input
                ref={fileInputRef}
                type="file"
                accept={trackMeta.accept}
                onChange={(e) => setFile(e.target.files?.[0] || null)}
                className="block w-full max-w-md cursor-pointer text-sm text-muted file:mr-3 file:rounded-lg file:border-0 file:bg-accent file:px-3 file:py-1.5 file:text-xs file:font-semibold file:text-accent-ink hover:file:bg-accent-strong"
              />
              <p className="mt-2 text-xs text-subtle">
                Accepted: <code className="font-mono">{trackMeta.accept}</code> · up to 250 MB (use Direct URL for larger checkpoints)
              </p>
              {file && (
                <p className="mt-2 font-mono text-xs text-good">
                  Selected: {file.name} ({(file.size / 1024).toFixed(1)} KB)
                </p>
              )}
            </div>
          ) : (
            <div className="mt-2.5">
              <input
                type="url"
                value={externalUrl}
                onChange={(e) => setExternalUrl(e.target.value)}
                placeholder="https://huggingface.co/.../resolve/main/model_iteration_10000.pt"
                className="w-full rounded-lg border border-line-strong bg-bg-sunk px-3 py-2.5 font-mono text-sm text-fg placeholder:text-subtle"
              />
              <p className="mt-1.5 text-xs text-subtle">
                Modal workers download the checkpoint directly from this URL during validation and head-to-head comparisons.
              </p>
            </div>
          )}
        </div>

        <label className="mt-5 flex cursor-pointer items-start gap-2.5 text-sm">
          <input
            type="checkbox"
            checked={autoEval}
            onChange={(e) => setAutoEval(e.target.checked)}
            className="mt-1 h-4 w-4 accent-[var(--accent)]"
          />
          <span className="text-muted">
            <strong className="font-semibold text-fg">Run placement matches immediately</strong> — automatically queue comparisons against baseline opponents so this policy gets an Elo rating right away.
          </span>
        </label>

        {error && (
          <div className="mt-4 rounded-xl border border-bad/40 bg-bad/10 px-4 py-3 text-sm text-bad">
            {error}
          </div>
        )}

        <div className="mt-6 flex flex-wrap items-center gap-3">
          <button type="submit" disabled={submitting} className="btn btn-primary h-11 px-6 disabled:opacity-60">
            {submitting ? "Uploading & Validating..." : "Submit Policy"}
          </button>
          <a href={`/compare/?track=${track}`} className="btn btn-ghost h-11">
            Open Policy Comparison Studio →
          </a>
        </div>
      </form>

      {/* Submission confirmation */}
      {result && (
        <div className="card border-good/40 bg-good/5 p-6">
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
              <strong className="text-fg uppercase">{result.policy.validationStatus}</strong>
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
                Placement comparisons ({result.comparisons.length}):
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
                          ? `${cm.winsA}W-${cm.draws}D-${cm.winsB}L (${Math.round((cm.scoreA ?? 0) * 100)}%)`
                          : cm.status === "failed"
                            ? `failed: ${cm.error}`
                            : `running on worker (${cm.runner})…`}
                      </span>
                    </div>
                    {cm.status === "running" && cm.logs && (
                      <p className="font-mono text-[0.7rem] text-subtle truncate">
                        {String(cm.logs).split("\n").slice(-1)[0]}
                      </p>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}
          <div className="mt-4 flex flex-wrap gap-3">
            <a href={`/compare/?track=${result.policy.track}&a=${encodeURIComponent(result.policy.id)}`} className="btn btn-primary h-9 text-xs">
              Compare against any policy →
            </a>
            <a href="/leaderboard/" className="btn btn-ghost h-9 text-xs">
              View live leaderboard
            </a>
          </div>
        </div>
      )}

      {/* CLI submission snippet */}
      <details className="card p-5">
        <summary className="cursor-pointer font-semibold text-sm">
          Submit straight from HPC / Terminal (curl one-liner)
        </summary>
        <p className="mt-2 text-xs text-muted">
          Run this directly from NYU Torch or your training machine to upload a checkpoint and kick off placement evaluations:
        </p>
        <pre className="codeblock mt-3 text-xs" tabIndex={0}>
          {curlSnippet}
        </pre>
      </details>
    </div>
  );
}
